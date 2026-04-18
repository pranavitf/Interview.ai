import { useCallback, useRef, useState } from "react";
import { GoogleGenAI, type LiveServerMessage, type Session } from "@google/genai";
import { supabase } from "@/integrations/supabase/client";
import {
  defaultLiveConnectModalities,
  GEMINI_LIVE_MODEL,
  getInterviewScoreTool,
} from "@/lib/liveInterviewScoreTool";
import { PcmPlaybackQueue, startMicPcmStreamer } from "@/lib/geminiLiveAudio";
import type { LiveMetrics } from "@/hooks/useBodyLanguage";

export type LiveInterviewScores = {
  overall: number;
  communication: number;
  body_language: number;
  content_quality: number;
  rationale: string;
};

export type LiveInterviewSetup = {
  jobTitle: string;
  company?: string;
  jobDescription?: string;
  resumeSummary?: string;
  targetDurationMinutes: number;
  isPro?: boolean;
};

type Status = "idle" | "connecting" | "live" | "error";

export function useGeminiLiveInterview() {
  const [status, setStatus] = useState<Status>("idle");
  const [scores, setScores] = useState<LiveInterviewScores | null>(null);
  const [inputTranscript, setInputTranscript] = useState("");
  const [outputTranscript, setOutputTranscript] = useState("");
  const [error, setError] = useState<string | null>(null);

  const sessionRef = useRef<Session | null>(null);
  const stopMicRef = useRef<(() => void) | null>(null);
  const stopVideoRef = useRef<(() => void) | null>(null);
  const metricsTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const playbackRef = useRef<PcmPlaybackQueue | null>(null);
  const scoreHistoryRef = useRef<LiveInterviewScores[]>([]);

  const teardown = useCallback(() => {
    if (metricsTimerRef.current) {
      clearInterval(metricsTimerRef.current);
      metricsTimerRef.current = null;
    }
    stopMicRef.current?.();
    stopMicRef.current = null;
    stopVideoRef.current?.();
    stopVideoRef.current = null;
    playbackRef.current?.close();
    playbackRef.current = null;
    try {
      sessionRef.current?.close();
    } catch {
      /* ignore */
    }
    sessionRef.current = null;
  }, []);

  const handleServerMessage = useCallback((msg: LiveServerMessage) => {
    const session = sessionRef.current;
    if (!session) return;

    if (msg.toolCall?.functionCalls?.length) {
      const responses: { id: string; name: string; response: Record<string, unknown> }[] = [];
      for (const fc of msg.toolCall.functionCalls) {
        if (fc.name === "update_interview_scores" && fc.args) {
          const a = fc.args as Record<string, unknown>;
          const next: LiveInterviewScores = {
            overall: Number(a.overall) || 0,
            communication: Number(a.communication) || 0,
            body_language: Number(a.body_language) || 0,
            content_quality: Number(a.content_quality) || 0,
            rationale: String(a.rationale ?? ""),
          };
          setScores(next);
          scoreHistoryRef.current.push(next);
        }
        if (fc.id && fc.name) {
          responses.push({
            id: fc.id,
            name: fc.name,
            response: { received: true },
          });
        }
      }
      if (responses.length) {
        session.sendToolResponse({ functionResponses: responses });
      }
    }

    const sc = msg.serverContent;
    if (sc?.inputTranscription?.text) {
      const t = sc.inputTranscription.text;
      setInputTranscript((prev) => prev + t);
    }
    if (sc?.outputTranscription?.text) {
      const t = sc.outputTranscription.text;
      setOutputTranscript((prev) => prev + t);
    }

    const parts = sc?.modelTurn?.parts;
    if (parts?.length && playbackRef.current) {
      void playbackRef.current.ensureRunning();
      for (const part of parts) {
        const id = part.inlineData;
        if (id?.mimeType?.startsWith("audio/") && id.data) {
          playbackRef.current.enqueueBase64Pcm(id.data);
        }
      }
    }

    if (sc?.interrupted) {
      /* let playback drain; optional: reset next play time */
    }
  }, []);

  const start = useCallback(
    async (
      setup: LiveInterviewSetup,
      media: { stream: MediaStream; videoEl: HTMLVideoElement | null },
      getMetrics: () => LiveMetrics,
    ): Promise<boolean> => {
      teardown();
      scoreHistoryRef.current = [];
      setScores(null);
      setInputTranscript("");
      setOutputTranscript("");
      setError(null);
      setStatus("connecting");

      try {
        const { data, error: fnError } = await supabase.functions.invoke<{
          token: string;
          model: string;
          systemInstruction: string;
          error?: string;
        }>("gemini-live-token", {
          body: {
            jobTitle: setup.jobTitle,
            company: setup.company,
            jobDescription: setup.jobDescription,
            resumeSummary: setup.resumeSummary,
            targetDurationMinutes: setup.targetDurationMinutes,
            isPro: setup.isPro,
          },
        });

        if (fnError) throw fnError;
        if (!data?.token || !data.systemInstruction) throw new Error(data?.error ?? "No live token");

        const ai = new GoogleGenAI({
          apiKey: data.token,
          httpOptions: { apiVersion: "v1alpha" },
        });

        playbackRef.current = new PcmPlaybackQueue(24000);

        const session = await ai.live.connect({
          model: data.model || GEMINI_LIVE_MODEL,
          config: {
            responseModalities: defaultLiveConnectModalities(),
            systemInstruction: data.systemInstruction,
            tools: [getInterviewScoreTool()],
            speechConfig: {
              voiceConfig: { prebuiltVoiceConfig: { voiceName: "Charon" } },
            },
            inputAudioTranscription: {},
            outputAudioTranscription: {},
            realtimeInputConfig: {
              automaticActivityDetection: {
                disabled: false,
                silenceDurationMs: 2000,
                prefixPaddingMs: 500,
              },
            },
          },
          callbacks: {
            onmessage: handleServerMessage,
            onerror: (e) => console.error("Live error", e),
            onclose: () => setStatus("idle"),
          },
        });

        sessionRef.current = session;

        stopMicRef.current = startMicPcmStreamer({
          stream: media.stream,
          onChunk: (blob) => {
            try {
              session.sendRealtimeInput({ audio: blob });
            } catch {
              /* closed */
            }
          },
        });

        if (media.videoEl) {
          const canvas = document.createElement("canvas");
          const w = 640;
          const h = 480;
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext("2d");
          const vid = media.videoEl;
          const id = window.setInterval(() => {
            if (!sessionRef.current || !ctx || !vid.videoWidth) return;
            ctx.drawImage(vid, 0, 0, w, h);
            canvas.toBlob(
              (b) => {
                if (b && sessionRef.current) {
                  try {
                    sessionRef.current.sendRealtimeInput({ video: b });
                  } catch {
                    /* ignore */
                  }
                }
              },
              "image/jpeg",
              0.55,
            );
          }, 1000);
          stopVideoRef.current = () => clearInterval(id);
        }

        metricsTimerRef.current = setInterval(() => {
          const s = sessionRef.current;
          if (!s) return;
          const m = getMetrics();
          try {
            s.sendRealtimeInput({
              text:
                `[BODY_LANGUAGE_METRICS] eye_contact=${Math.round(m.eyeContact)} posture=${Math.round(m.posture)} smile=${Math.round(m.smile)} stability=${Math.round(m.stability)} (0-100, local vision).`,
            });
          } catch {
            /* ignore */
          }
        }, 4500);

        setStatus("live");
        return true;
      } catch (e) {
        console.error(e);
        setError(e instanceof Error ? e.message : "Live interview failed");
        setStatus("error");
        teardown();
        return false;
      }
    },
    [handleServerMessage, teardown],
  );

  const stop = useCallback(() => {
    teardown();
    setStatus("idle");
  }, [teardown]);

  const getScoreHistory = useCallback(() => scoreHistoryRef.current.slice(), []);

  return {
    status,
    scores,
    inputTranscript,
    outputTranscript,
    error,
    start,
    stop,
    getScoreHistory,
  };
}
