import { useEffect, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { CATEGORIES, pickRandomQuestion } from "@/lib/categories";
import { useBodyLanguage } from "@/hooks/useBodyLanguage";
import { useSpeechTranscript } from "@/hooks/useSpeechTranscript";
import { useAuth } from "@/hooks/useAuth";
import { useGeminiLiveInterview } from "@/hooks/useGeminiLiveInterview";
import { supabase } from "@/integrations/supabase/client";
import type { Json } from "@/integrations/supabase/types";
import MetricsOverlay from "@/components/MetricsOverlay";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Slider } from "@/components/ui/slider";
import { toast } from "@/hooks/use-toast";
import {
  Camera,
  Mic,
  MicOff,
  Play,
  StopCircle,
  RefreshCw,
  Loader2,
  Sparkles,
  ArrowRight,
  Radio,
  FileText,
  Check,
} from "lucide-react";

type Phase = "setup" | "live" | "scoring" | "result";
type PracticeTab = "classic" | "live";
type LivePhase = "setup" | "session" | "scoring" | "result";

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  let binary = "";
  const bytes = new Uint8Array(buffer);
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export default function Practice() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const { user, profile } = useAuth();

  const [tab, setTab] = useState<PracticeTab>("live");

  const [category, setCategory] = useState(params.get("cat") ?? "behavioral");
  const [question, setQuestion] = useState(() => pickRandomQuestion(category));
  const [phase, setPhase] = useState<Phase>("setup");
  const [stream, setStream] = useState<MediaStream | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const metricsRef = useRef({ eyeContact: 0, posture: 0, smile: 0, stability: 0, faceDetected: false });
  const [elapsed, setElapsed] = useState(0);
  const startedAtRef = useRef<number | null>(null);
  const [feedback, setFeedback] = useState<{
    feedback_markdown: string;
    overall_score: number;
    strengths: string[];
    improvements: string[];
  } | null>(null);
  const [scoring, setScoring] = useState(false);

  const [livePhase, setLivePhase] = useState<LivePhase>("setup");
  const [jobTitle, setJobTitle] = useState("");
  const [company, setCompany] = useState("");
  const [jobDescription, setJobDescription] = useState("");
  const [resumeText, setResumeText] = useState("");
  const [resumeSummary, setResumeSummary] = useState("");
  const [parsingResume, setParsingResume] = useState(false);
  const [targetDurationMinutes, setTargetDurationMinutes] = useState(20);
  const [liveElapsed, setLiveElapsed] = useState(0);
  const liveStartedAtRef = useRef<number | null>(null);
  const [liveFeedback, setLiveFeedback] = useState<typeof feedback>(null);

  const live = useGeminiLiveInterview();

  const bodyRunning =
    (tab === "classic" && (phase === "live" || phase === "scoring")) ||
    (tab === "live" && (livePhase === "session" || livePhase === "scoring"));

  const { metrics, ready: bodyReady, error: bodyError, reset: resetMetrics } = useBodyLanguage({
    videoEl: videoRef.current,
    running: bodyRunning,
  });
  metricsRef.current = metrics;

  const { transcript, supported: speechSupported, reset: resetTranscript } = useSpeechTranscript(
    tab === "classic" && phase === "live",
  );

  const cameraActive =
    (tab === "classic" && (phase === "setup" || phase === "live" || phase === "scoring")) ||
    (tab === "live" && (livePhase === "setup" || livePhase === "session" || livePhase === "scoring"));

  useEffect(() => {
    if (!cameraActive) return;
    if (!stream) {
      navigator.mediaDevices
        .getUserMedia({ video: { width: 1280, height: 720 }, audio: true })
        .then((s) => {
          setStream(s);
          if (videoRef.current) {
            videoRef.current.srcObject = s;
            videoRef.current.play().catch(() => {});
          }
        })
        .catch((e) => toast({ title: "Camera blocked", description: e.message, variant: "destructive" }));
    } else if (videoRef.current && videoRef.current.srcObject !== stream) {
      videoRef.current.srcObject = stream;
      videoRef.current.play().catch(() => {});
    }
  }, [cameraActive, phase, livePhase, stream, tab]);

  useEffect(() => {
    return () => {
      stream?.getTracks().forEach((t) => t.stop());
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (tab !== "classic" || phase !== "live") return;
    const id = setInterval(() => {
      if (startedAtRef.current) setElapsed(Math.floor((Date.now() - startedAtRef.current) / 1000));
    }, 250);
    return () => clearInterval(id);
  }, [phase, tab]);

  useEffect(() => {
    if (tab !== "live" || livePhase !== "session") return;
    const id = setInterval(() => {
      if (liveStartedAtRef.current) {
        setLiveElapsed(Math.floor((Date.now() - liveStartedAtRef.current) / 1000));
      }
    }, 250);
    return () => clearInterval(id);
  }, [livePhase, tab]);

  const onTabChange = (v: string) => {
    if (livePhase === "session" && v !== "live") {
      toast({ title: "End the live interview first", variant: "destructive" });
      return;
    }
    setTab(v as PracticeTab);
  };

  const handleStart = () => {
    resetMetrics();
    resetTranscript();
    setElapsed(0);
    startedAtRef.current = Date.now();
    setPhase("live");
  };

  const handleStop = async () => {
    setPhase("scoring");
    setScoring(true);
    const overall = Math.round(
      metrics.eyeContact * 0.3 + metrics.posture * 0.25 + metrics.smile * 0.15 + metrics.stability * 0.3,
    );
    try {
      const { data, error } = await supabase.functions.invoke("coach-feedback", {
        body: {
          question,
          transcript,
          metrics: {
            eyeContact: metrics.eyeContact,
            posture: metrics.posture,
            smile: metrics.smile,
            stability: metrics.stability,
          },
          category,
          isPro: !!profile?.is_pro,
        },
      });
      if (error) throw error;
      if (data?.error) throw new Error(data.error);

      const fb = data as {
        feedback_markdown: string;
        overall_score: number;
        strengths: string[];
        improvements: string[];
      };
      setFeedback(fb);

      if (user) {
        await supabase.from("interview_sessions").insert({
          user_id: user.id,
          category,
          question,
          answer_transcript: transcript,
          eye_contact_score: metrics.eyeContact,
          posture_score: metrics.posture,
          smile_score: metrics.smile,
          stability_score: metrics.stability,
          overall_score: fb.overall_score ?? overall,
          ai_feedback: fb.feedback_markdown,
          duration_seconds: elapsed,
          is_pro_feedback: !!profile?.is_pro,
          session_mode: "classic",
        });
      }
      setPhase("result");
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : "Please try again";
      toast({ title: "Coach unavailable", description: msg, variant: "destructive" });
      setPhase("live");
    } finally {
      setScoring(false);
    }
  };

  const handleNext = () => {
    setFeedback(null);
    setQuestion(pickRandomQuestion(category));
    setPhase("setup");
  };

  const handleParseResume = async () => {
    if (!resumeText.trim()) {
      toast({
        title: "Add resume text",
        description: "Paste your resume or upload a PDF below.",
        variant: "destructive",
      });
      return;
    }
    setParsingResume(true);
    try {
      const { data, error } = await supabase.functions.invoke<{
        resumeSummary: string;
        error?: string;
      }>("parse-resume", { body: { resumeText } });
      if (error) throw error;
      if (data?.error) throw new Error(data.error);
      if (!data?.resumeSummary) throw new Error("No summary returned");
      setResumeSummary(data.resumeSummary);
      toast({ title: "Resume ready", description: "Summary will be sent to your interviewer." });
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : "Parse failed";
      toast({ title: "Could not parse resume", description: msg, variant: "destructive" });
    } finally {
      setParsingResume(false);
    }
  };

  const handleResumeFile = async (file: File | null) => {
    if (!file) return;
    if (file.type === "application/pdf") {
      const buf = await file.arrayBuffer();
      const b64 = arrayBufferToBase64(buf);
      setParsingResume(true);
      try {
        const { data, error } = await supabase.functions.invoke<{
          resumeSummary: string;
          error?: string;
        }>("parse-resume", { body: { resumePdfBase64: b64 } });
        if (error) throw error;
        if (data?.error) throw new Error(data.error);
        if (!data?.resumeSummary) throw new Error("No summary returned");
        setResumeSummary(data.resumeSummary);
        toast({ title: "Resume ready", description: "PDF processed for the interview." });
      } catch (e: unknown) {
        const msg = e instanceof Error ? e.message : "Parse failed";
        toast({ title: "Could not parse PDF", description: msg, variant: "destructive" });
      } finally {
        setParsingResume(false);
      }
      return;
    }
    const text = await file.text();
    setResumeText(text);
    toast({ title: "Resume loaded", description: "Review the text field, then click Parse resume." });
  };

  const handleLiveStart = async () => {
    if (!jobTitle.trim()) {
      toast({
        title: "Job title required",
        description: "Enter the role you are practicing for.",
        variant: "destructive",
      });
      return;
    }
    if (!stream) {
      toast({ title: "Camera not ready", description: "Allow camera and microphone.", variant: "destructive" });
      return;
    }
    resetMetrics();
    setLiveFeedback(null);
    liveStartedAtRef.current = Date.now();
    setLiveElapsed(0);
    setLivePhase("session");
    const ok = await live.start(
      {
        jobTitle: jobTitle.trim(),
        company: company.trim() || undefined,
        jobDescription: jobDescription.trim() || undefined,
        resumeSummary: resumeSummary.trim() || undefined,
        targetDurationMinutes,
        isPro: !!profile?.is_pro,
      },
      { stream, videoEl: videoRef.current },
      () => metricsRef.current,
    );
    if (!ok) {
      setLivePhase("setup");
      liveStartedAtRef.current = null;
    }
  };

  const handleLiveStop = async () => {
    setLivePhase("scoring");
    const durationSec = liveStartedAtRef.current
      ? Math.floor((Date.now() - liveStartedAtRef.current) / 1000)
      : liveElapsed;
    live.stop();
    const combinedTranscript =
      `Candidate (transcribed):\n${live.inputTranscript}\n\nInterviewer (transcribed):\n${live.outputTranscript}`;
    const m = metricsRef.current;
    const overallBlend = live.scores
      ? Math.round(live.scores.overall)
      : Math.round(m.eyeContact * 0.3 + m.posture * 0.25 + m.smile * 0.15 + m.stability * 0.3);

    try {
      const { data, error } = await supabase.functions.invoke("coach-feedback", {
        body: {
          question: `Live voice interview for: ${jobTitle.trim()}`,
          transcript: combinedTranscript.slice(0, 120_000),
          metrics: {
            eyeContact: m.eyeContact,
            posture: m.posture,
            smile: m.smile,
            stability: m.stability,
          },
          category: `Target role: ${jobTitle.trim()}`,
          isPro: !!profile?.is_pro,
        },
      });
      if (error) throw error;
      if (data?.error) throw new Error(data.error);
      const fb = data as {
        feedback_markdown: string;
        overall_score: number;
        strengths: string[];
        improvements: string[];
      };
      setLiveFeedback(fb);

      if (user) {
        await supabase.from("interview_sessions").insert({
          user_id: user.id,
          category: "gemini_live",
          question: `Live interview: ${jobTitle.trim()}`,
          answer_transcript: combinedTranscript.slice(0, 500_000),
          eye_contact_score: m.eyeContact,
          posture_score: m.posture,
          smile_score: m.smile,
          stability_score: m.stability,
          overall_score: fb.overall_score ?? overallBlend,
          ai_feedback: fb.feedback_markdown,
          duration_seconds: durationSec,
          is_pro_feedback: !!profile?.is_pro,
          session_mode: "live",
          job_title: jobTitle.trim(),
          job_description: jobDescription.trim() || null,
          resume_summary: resumeSummary.trim() || null,
          target_duration_minutes: targetDurationMinutes,
          live_score_snapshots: live.getScoreHistory() as unknown as Json,
        });
      }
      setLivePhase("result");
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : "Please try again";
      toast({ title: "Coach unavailable", description: msg, variant: "destructive" });
      setLivePhase("setup");
    }
  };

  const handleLiveNext = () => {
    setLiveFeedback(null);
    setLivePhase("setup");
    liveStartedAtRef.current = null;
    setLiveElapsed(0);
  };

  const topBarLabel =
    tab === "classic"
      ? phase === "live"
        ? `REC · ${String(Math.floor(elapsed / 60)).padStart(2, "0")}:${String(elapsed % 60).padStart(2, "0")}`
        : phase === "setup"
          ? "READY"
          : phase.toUpperCase()
      : livePhase === "session"
        ? `LIVE · ${String(Math.floor(liveElapsed / 60)).padStart(2, "0")}:${String(liveElapsed % 60).padStart(2, "0")} / ${targetDurationMinutes}m goal`
        : livePhase === "setup"
          ? "READY"
          : livePhase.toUpperCase();

  const showFaceHint =
    (tab === "classic" && phase === "live" && !metrics.faceDetected) ||
    (tab === "live" && livePhase === "session" && !metrics.faceDetected);

  const showMetricsOverlay =
    stream &&
    ((tab === "classic" && (phase === "live" || phase === "setup")) ||
      (tab === "live" && (livePhase === "session" || livePhase === "setup")));

  const showScoringOverlay =
    (tab === "classic" && phase === "scoring") || (tab === "live" && livePhase === "scoring");

  const scoringMessage =
    tab === "live" && livePhase === "scoring"
      ? "Coach is summarizing your live session…"
      : "Coach is analyzing your answer…";

  return (
    <main className="container py-8">
      <Tabs value={tab} onValueChange={onTabChange} className="space-y-6">
        <TabsList className="grid w-full max-w-md grid-cols-2">
          <TabsTrigger value="live" className="gap-2">
            <Radio className="h-4 w-4" /> Gemini Live
          </TabsTrigger>
          <TabsTrigger value="classic">Classic practice</TabsTrigger>
        </TabsList>

        <div className="grid lg:grid-cols-3 gap-6">
          <div className="lg:col-span-1 space-y-4">
            <TabsContent value="live" className="mt-0 space-y-4">
              <Card className="p-5 space-y-4">
                <p className="text-xs uppercase tracking-widest text-muted-foreground">Role & context</p>
                <div className="space-y-2">
                  <Label htmlFor="job-title">Job title</Label>
                  <Input
                    id="job-title"
                    placeholder="e.g. Staff Software Engineer"
                    value={jobTitle}
                    disabled={livePhase === "session" || livePhase === "scoring"}
                    onChange={(e) => setJobTitle(e.target.value)}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="company">Company (optional)</Label>
                  <Input
                    id="company"
                    placeholder="e.g. Acme Corp"
                    value={company}
                    disabled={livePhase === "session" || livePhase === "scoring"}
                    onChange={(e) => setCompany(e.target.value)}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="jd">Job description (optional)</Label>
                  <Textarea
                    id="jd"
                    placeholder="Paste a short JD or focus areas…"
                    value={jobDescription}
                    disabled={livePhase === "session" || livePhase === "scoring"}
                    onChange={(e) => setJobDescription(e.target.value)}
                    rows={4}
                    className="resize-y min-h-[80px]"
                  />
                </div>
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <Label>Target duration (minutes)</Label>
                    <span className="text-sm font-mono text-muted-foreground">{targetDurationMinutes}</span>
                  </div>
                  <Slider
                    value={[targetDurationMinutes]}
                    min={5}
                    max={45}
                    step={5}
                    disabled={livePhase === "session" || livePhase === "scoring"}
                    onValueChange={(v) => setTargetDurationMinutes(v[0] ?? 20)}
                  />
                </div>
              </Card>

              <Card className="p-5 space-y-3">
                <p className="text-xs uppercase tracking-widest text-muted-foreground">Resume</p>
                <Textarea
                  placeholder="Paste resume text, or upload PDF below…"
                  value={resumeText}
                  disabled={livePhase === "session" || livePhase === "scoring"}
                  onChange={(e) => setResumeText(e.target.value)}
                  rows={5}
                  className="resize-y min-h-[100px]"
                />
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    disabled={parsingResume || livePhase === "session" || livePhase === "scoring"}
                    onClick={() => void handleParseResume()}
                  >
                    {parsingResume ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <FileText className="h-4 w-4 mr-1" />
                    )}
                    Parse resume
                  </Button>
                  <label className="cursor-pointer">
                    <span className="inline-flex items-center justify-center rounded-md text-sm font-medium border border-input bg-background hover:bg-accent px-3 py-1.5 h-9">
                      Upload PDF
                    </span>
                    <input
                      type="file"
                      accept=".pdf,.txt"
                      className="hidden"
                      disabled={livePhase === "session" || livePhase === "scoring"}
                      onChange={(e) => void handleResumeFile(e.target.files?.[0] ?? null)}
                    />
                  </label>
                </div>
                {resumeSummary ? (
                  <p className="text-xs text-muted-foreground leading-relaxed line-clamp-6">{resumeSummary}</p>
                ) : (
                  <p className="text-xs text-muted-foreground italic">Parsed summary appears here for the AI interviewer.</p>
                )}
              </Card>

              {livePhase === "setup" && (
                <Button
                  onClick={() => void handleLiveStart()}
                  disabled={!bodyReady || live.status === "connecting"}
                  size="lg"
                  className="w-full bg-foreground text-background hover:bg-foreground/90"
                >
                  {live.status === "connecting" ? (
                    <>
                      <Loader2 className="h-4 w-4 mr-2 animate-spin" /> Connecting…
                    </>
                  ) : bodyReady ? (
                    <>
                      <Play className="h-4 w-4 mr-2" /> Start Live interview
                    </>
                  ) : (
                    <>
                      <Loader2 className="h-4 w-4 mr-2 animate-spin" /> Loading models…
                    </>
                  )}
                </Button>
              )}
              {livePhase === "session" && (
                <Button onClick={() => void handleLiveStop()} size="lg" variant="destructive" className="w-full">
                  <StopCircle className="h-4 w-4 mr-2" /> End & get written feedback
                </Button>
              )}
              {live.error && <p className="text-xs text-destructive">{live.error}</p>}
              {bodyError && tab === "live" && <p className="text-xs text-destructive">{bodyError}</p>}

              {livePhase === "session" && (
                <Card className="p-5 space-y-3">
                  <p className="text-xs uppercase tracking-widest text-muted-foreground">Live scores (AI)</p>
                  {live.scores ? (
                    <div className="space-y-2 text-sm">
                      <div className="grid grid-cols-2 gap-2 font-mono text-xs">
                        <span>Overall {Math.round(live.scores.overall)}</span>
                        <span>Comm. {Math.round(live.scores.communication)}</span>
                        <span>Body {Math.round(live.scores.body_language)}</span>
                        <span>Content {Math.round(live.scores.content_quality)}</span>
                      </div>
                      <p className="text-muted-foreground leading-snug">{live.scores.rationale}</p>
                    </div>
                  ) : (
                    <p className="text-sm text-muted-foreground italic">Scores update as the conversation progresses.</p>
                  )}
                </Card>
              )}

              {(livePhase === "session" || livePhase === "scoring") && (
                <Card className="p-5 space-y-2">
                  <p className="text-xs uppercase tracking-widest text-muted-foreground">Transcripts</p>
                  <div className="text-xs max-h-[120px] overflow-auto text-muted-foreground">
                    <p className="font-medium text-foreground mb-1">You</p>
                    <p className="mb-2">{live.inputTranscript || "…"}</p>
                    <p className="font-medium text-foreground mb-1">Interviewer</p>
                    <p>{live.outputTranscript || "…"}</p>
                  </div>
                </Card>
              )}
            </TabsContent>

            <TabsContent value="classic" className="mt-0 space-y-4">
              <Card className="p-5">
                <p className="text-xs uppercase tracking-widest text-muted-foreground mb-2">Category</p>
                <div className="flex flex-wrap gap-2">
                  {CATEGORIES.map((c) => (
                    <button
                      key={c.id}
                      disabled={phase === "live" || phase === "scoring"}
                      onClick={() => {
                        setCategory(c.id);
                        setQuestion(pickRandomQuestion(c.id));
                      }}
                      className={`text-xs px-3 py-1.5 rounded-full border transition-colors ${
                        category === c.id
                          ? "bg-foreground text-background border-foreground"
                          : "bg-background border-border hover:border-foreground/40"
                      }`}
                    >
                      {c.label}
                    </button>
                  ))}
                </div>
              </Card>

              <Card className="p-5">
                <div className="flex items-center justify-between mb-2">
                  <p className="text-xs uppercase tracking-widest text-muted-foreground">Question</p>
                  {phase === "setup" && (
                    <button
                      onClick={() => setQuestion(pickRandomQuestion(category))}
                      className="text-xs text-accent hover:underline flex items-center gap-1"
                    >
                      <RefreshCw className="h-3 w-3" /> shuffle
                    </button>
                  )}
                </div>
                <p className="font-display text-xl leading-snug">{question}</p>
              </Card>

              <Card className="p-5">
                <p className="text-xs uppercase tracking-widest text-muted-foreground mb-3">Live transcript</p>
                <div className="text-sm min-h-[100px] max-h-[200px] overflow-auto leading-relaxed">
                  {!speechSupported && (
                    <p className="text-muted-foreground italic">
                      Speech recognition not supported in this browser. Use Chrome/Edge for transcription.
                    </p>
                  )}
                  {speechSupported &&
                    (transcript ? (
                      <p>{transcript}</p>
                    ) : (
                      <p className="text-muted-foreground italic">Your spoken answer will appear here as you speak.</p>
                    ))}
                </div>
              </Card>

              {phase === "setup" && (
                <Button
                  onClick={handleStart}
                  disabled={!bodyReady}
                  size="lg"
                  className="w-full bg-foreground text-background hover:bg-foreground/90"
                >
                  {bodyReady ? (
                    <>
                      <Play className="h-4 w-4 mr-2" /> Start session
                    </>
                  ) : (
                    <>
                      <Loader2 className="h-4 w-4 mr-2 animate-spin" /> Loading models…
                    </>
                  )}
                </Button>
              )}
              {phase === "live" && (
                <Button onClick={handleStop} size="lg" variant="destructive" className="w-full">
                  <StopCircle className="h-4 w-4 mr-2" /> End & get feedback
                </Button>
              )}
              {bodyError && tab === "classic" && <p className="text-xs text-destructive">{bodyError}</p>}
            </TabsContent>
          </div>

          <div className="lg:col-span-2 space-y-4">
            <div className="relative rounded-3xl overflow-hidden bg-gradient-ink aspect-video shadow-elegant">
              <video ref={videoRef} muted playsInline className="absolute inset-0 w-full h-full object-cover scale-x-[-1]" />
              {!stream && (
                <div className="absolute inset-0 flex flex-col items-center justify-center text-primary-foreground/80 gap-3">
                  <Camera className="h-10 w-10" />
                  <p className="text-sm">Allow camera & microphone to begin</p>
                </div>
              )}

              <div className="absolute top-4 left-4 right-4 flex items-center justify-between">
                <div className="flex items-center gap-2 px-3 py-1.5 rounded-full bg-background/80 backdrop-blur-sm border border-border/40 text-xs">
                  {(tab === "classic" && phase === "live") || (tab === "live" && livePhase === "session") ? (
                    <>
                      <span className="relative flex h-2 w-2">
                        <span className="absolute inline-flex h-full w-full rounded-full bg-destructive animate-pulse-ring" />
                        <span className="relative inline-flex h-2 w-2 rounded-full bg-destructive" />
                      </span>
                      <span className="font-mono">{topBarLabel}</span>
                    </>
                  ) : (
                    <span className="font-mono">{topBarLabel}</span>
                  )}
                </div>
                {tab === "classic" && phase === "live" && (
                  <div className="flex items-center gap-2 px-3 py-1.5 rounded-full bg-background/80 backdrop-blur-sm text-xs">
                    {speechSupported ? <Mic className="h-3 w-3 text-accent" /> : <MicOff className="h-3 w-3 text-muted-foreground" />}
                    <span>{speechSupported ? "Listening" : "Mic not supported"}</span>
                  </div>
                )}
                {tab === "live" && livePhase === "session" && (
                  <div className="flex items-center gap-2 px-3 py-1.5 rounded-full bg-background/80 backdrop-blur-sm text-xs">
                    <Mic className="h-3 w-3 text-accent" />
                    <span>Gemini Live</span>
                  </div>
                )}
              </div>

              {showMetricsOverlay && (
                <div className="absolute bottom-4 left-4 hidden sm:block">
                  <MetricsOverlay metrics={metrics} />
                </div>
              )}

              {showFaceHint && (
                <div className="absolute inset-x-0 bottom-4 sm:bottom-auto sm:top-1/2 sm:-translate-y-1/2 mx-auto w-fit px-4 py-2 rounded-full bg-background/90 backdrop-blur-md text-sm">
                  Center your face in the frame
                </div>
              )}

              {showScoringOverlay && (
                <div className="absolute inset-0 bg-background/80 backdrop-blur-md flex flex-col items-center justify-center gap-3">
                  <Loader2 className="h-10 w-10 animate-spin text-accent" />
                  <p className="font-display text-xl">{scoringMessage}</p>
                </div>
              )}
            </div>

            {showMetricsOverlay && (
              <div className="mt-4 sm:hidden">
                <MetricsOverlay metrics={metrics} large />
              </div>
            )}

            <TabsContent value="classic" className="mt-0">
              {phase === "result" && feedback && (
                <Card className="p-6 lg:p-8 animate-fade-up">
                  <div className="flex items-start justify-between gap-4 mb-6 flex-wrap">
                    <div>
                      <p className="text-xs uppercase tracking-widest text-muted-foreground mb-1">Overall score</p>
                      <p className="font-display text-6xl leading-none">
                        {feedback.overall_score}
                        <span className="text-2xl text-muted-foreground">/100</span>
                      </p>
                    </div>
                    {profile?.is_pro && (
                      <span className="inline-flex items-center gap-1 text-xs font-medium px-2 py-1 rounded-full bg-gradient-pro text-primary-foreground">
                        <Sparkles className="h-3 w-3" /> PRO feedback
                      </span>
                    )}
                  </div>

                  <div className="grid sm:grid-cols-2 gap-4 mb-6">
                    <div className="p-4 rounded-xl bg-secondary/50">
                      <p className="text-xs uppercase tracking-widest text-muted-foreground mb-2">Strengths</p>
                      <ul className="space-y-1.5 text-sm">
                        {feedback.strengths.map((s, i) => (
                          <li key={i} className="flex gap-2">
                            <Check className="h-4 w-4 shrink-0 text-accent" />
                            {s}
                          </li>
                        ))}
                      </ul>
                    </div>
                    <div className="p-4 rounded-xl bg-secondary/50">
                      <p className="text-xs uppercase tracking-widest text-muted-foreground mb-2">Improvements</p>
                      <ul className="space-y-1.5 text-sm">
                        {feedback.improvements.map((s, i) => (
                          <li key={i} className="flex gap-2">
                            <span className="text-accent">→</span>
                            {s}
                          </li>
                        ))}
                      </ul>
                    </div>
                  </div>

                  <div className="prose prose-sm max-w-none whitespace-pre-wrap text-foreground leading-relaxed">
                    {feedback.feedback_markdown}
                  </div>

                  <div className="mt-6 flex flex-wrap gap-3">
                    <Button onClick={handleNext} className="bg-foreground text-background hover:bg-foreground/90">
                      Practice another <ArrowRight className="h-4 w-4 ml-2" />
                    </Button>
                    <Button variant="outline" onClick={() => navigate("/dashboard")}>
                      View dashboard
                    </Button>
                    {!profile?.is_pro && (
                      <Button
                        variant="outline"
                        className="border-accent text-accent hover:bg-accent hover:text-accent-foreground"
                        onClick={() => navigate("/pro")}
                      >
                        <Sparkles className="h-4 w-4 mr-2" /> Unlock deeper feedback
                      </Button>
                    )}
                  </div>
                </Card>
              )}
            </TabsContent>

            <TabsContent value="live" className="mt-0">
              {livePhase === "result" && liveFeedback && (
                <Card className="p-6 lg:p-8 animate-fade-up">
                  <div className="flex items-start justify-between gap-4 mb-6 flex-wrap">
                    <div>
                      <p className="text-xs uppercase tracking-widest text-muted-foreground mb-1">Session score</p>
                      <p className="font-display text-6xl leading-none">
                        {liveFeedback.overall_score}
                        <span className="text-2xl text-muted-foreground">/100</span>
                      </p>
                    </div>
                    {profile?.is_pro && (
                      <span className="inline-flex items-center gap-1 text-xs font-medium px-2 py-1 rounded-full bg-gradient-pro text-primary-foreground">
                        <Sparkles className="h-3 w-3" /> PRO feedback
                      </span>
                    )}
                  </div>

                  <div className="grid sm:grid-cols-2 gap-4 mb-6">
                    <div className="p-4 rounded-xl bg-secondary/50">
                      <p className="text-xs uppercase tracking-widest text-muted-foreground mb-2">Strengths</p>
                      <ul className="space-y-1.5 text-sm">
                        {liveFeedback.strengths.map((s, i) => (
                          <li key={i} className="flex gap-2">
                            <Check className="h-4 w-4 shrink-0 text-accent" />
                            {s}
                          </li>
                        ))}
                      </ul>
                    </div>
                    <div className="p-4 rounded-xl bg-secondary/50">
                      <p className="text-xs uppercase tracking-widest text-muted-foreground mb-2">Improvements</p>
                      <ul className="space-y-1.5 text-sm">
                        {liveFeedback.improvements.map((s, i) => (
                          <li key={i} className="flex gap-2">
                            <span className="text-accent">→</span>
                            {s}
                          </li>
                        ))}
                      </ul>
                    </div>
                  </div>

                  <div className="prose prose-sm max-w-none whitespace-pre-wrap text-foreground leading-relaxed">
                    {liveFeedback.feedback_markdown}
                  </div>

                  <div className="mt-6 flex flex-wrap gap-3">
                    <Button onClick={handleLiveNext} className="bg-foreground text-background hover:bg-foreground/90">
                      New live session <ArrowRight className="h-4 w-4 ml-2" />
                    </Button>
                    <Button variant="outline" onClick={() => navigate("/dashboard")}>
                      View dashboard
                    </Button>
                  </div>
                </Card>
              )}
            </TabsContent>
          </div>
        </div>
      </Tabs>
    </main>
  );
}
