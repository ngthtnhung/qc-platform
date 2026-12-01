"use client";

import { useEffect, useRef, useState } from "react";

type YtTrack = {
  id: string;
  label: string;
  url: string;
};

const YOUTUBE_PLAYLIST: YtTrack[] = [
  { id: "eczV_lwF8TQ", label: "Chill Playlist #1", url: "https://youtu.be/eczV_lwF8TQ" },
  { id: "Wo2G9740xyE", label: "Chill Playlist #2", url: "https://youtu.be/Wo2G9740xyE" },
  { id: "FjHGZj2IjBk", label: "Chill Playlist #3", url: "https://youtu.be/FjHGZj2IjBk" },
  { id: "Idj-wciAeMo", label: "Chill Playlist #4", url: "https://youtu.be/Idj-wciAeMo" },
  { id: "pJf8f2uQY1s", label: "Chill Playlist #5", url: "https://youtu.be/pJf8f2uQY1s" },
];

const MUSIC_PREF_KEY = "qc_chill_yt_pref_v2";

type YTPlayerInstance = {
  playVideo: () => void;
  pauseVideo: () => void;
  loadVideoById: (id: string) => void;
  cueVideoById: (id: string) => void;
  setVolume: (vol: number) => void;
  getPlayerState: () => number;
  getVideoData?: () => { title?: string; video_id?: string };
  destroy: () => void;
};

declare global {
  interface Window {
    YT?: {
      Player: new (
        el: HTMLElement | string,
        opts: {
          height: string | number;
          width: string | number;
          videoId: string;
          playerVars?: Record<string, string | number>;
          events?: {
            onReady?: (e: { target: YTPlayerInstance }) => void;
            onStateChange?: (e: { data: number; target: YTPlayerInstance }) => void;
            onError?: () => void;
          };
        },
      ) => YTPlayerInstance;
      PlayerState?: { ENDED: number; PLAYING: number; PAUSED: number };
    };
    onYouTubeIframeAPIReady?: () => void;
  }
}

let ytApiPromise: Promise<void> | null = null;
function loadYouTubeIframeApi(): Promise<void> {
  if (typeof window === "undefined") return Promise.resolve();
  if (window.YT?.Player) return Promise.resolve();
  if (ytApiPromise) return ytApiPromise;
  ytApiPromise = new Promise<void>((resolve) => {
    const prev = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      prev?.();
      resolve();
    };
    if (!document.getElementById("qc-yt-iframe-api")) {
      const s = document.createElement("script");
      s.id = "qc-yt-iframe-api";
      s.src = "https://www.youtube.com/iframe_api";
      s.async = true;
      document.head.appendChild(s);
    }
  });
  return ytApiPromise;
}

/** Trình phát nhạc chill từ 5 link YouTube: mặc định tự phát khi vào trang, ghi nhớ khi người dùng tắt. */
export function ChillMusicWidget() {
  const [open, setOpen] = useState(false);
  const [enabled, setEnabled] = useState(true);
  const [isPlaying, setIsPlaying] = useState(false);
  const [trackIdx, setTrackIdx] = useState(0);
  const [volume, setVolume] = useState(40);
  const [nowTitle, setNowTitle] = useState("");
  const [needsGesture, setNeedsGesture] = useState(false);

  const wrapRef = useRef<HTMLDivElement | null>(null);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const playerRef = useRef<YTPlayerInstance | null>(null);
  const readyRef = useRef(false);
  const enabledRef = useRef(true);
  const trackIdxRef = useRef(0);
  const volumeRef = useRef(40);

  useEffect(() => {
    enabledRef.current = enabled;
  }, [enabled]);
  useEffect(() => {
    trackIdxRef.current = trackIdx;
  }, [trackIdx]);
  useEffect(() => {
    volumeRef.current = volume;
  }, [volume]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  function savePref(nextEnabled: boolean, nextIdx: number, nextVol: number) {
    try {
      window.localStorage.setItem(
        MUSIC_PREF_KEY,
        JSON.stringify({ enabled: nextEnabled, trackIdx: nextIdx, volume: nextVol }),
      );
    } catch { /* ignore */ }
  }

  useEffect(() => {
    let initialEnabled = true;
    let initialIdx = 0;
    let initialVol = 40;
    try {
      const saved = JSON.parse(window.localStorage.getItem(MUSIC_PREF_KEY) || "null");
      if (saved && typeof saved === "object") {
        if (typeof saved.enabled === "boolean") initialEnabled = saved.enabled;
        if (typeof saved.trackIdx === "number" && saved.trackIdx >= 0 && saved.trackIdx < YOUTUBE_PLAYLIST.length) {
          initialIdx = saved.trackIdx;
        }
        if (typeof saved.volume === "number" && saved.volume >= 0 && saved.volume <= 100) {
          initialVol = saved.volume;
        }
      }
    } catch { /* ignore */ }
    setEnabled(initialEnabled);
    setTrackIdx(initialIdx);
    setVolume(initialVol);
    enabledRef.current = initialEnabled;
    trackIdxRef.current = initialIdx;
    volumeRef.current = initialVol;

    let cancelled = false;
    let gestureCleanup: (() => void) | null = null;

    const armGestureAutoplay = () => {
      if (gestureCleanup || !enabledRef.current) return;
      setNeedsGesture(true);
      const resume = () => {
        if (enabledRef.current && readyRef.current && playerRef.current) {
          try {
            playerRef.current.setVolume(volumeRef.current);
            playerRef.current.playVideo();
          } catch { /* ignore */ }
        }
        setNeedsGesture(false);
        gestureCleanup?.();
        gestureCleanup = null;
      };
      window.addEventListener("pointerdown", resume, { once: true });
      window.addEventListener("keydown", resume, { once: true });
      gestureCleanup = () => {
        window.removeEventListener("pointerdown", resume);
        window.removeEventListener("keydown", resume);
      };
    };

    void loadYouTubeIframeApi().then(() => {
      if (cancelled || !hostRef.current || !window.YT?.Player) return;
      const player = new window.YT.Player(hostRef.current, {
        height: "1",
        width: "1",
        videoId: YOUTUBE_PLAYLIST[initialIdx].id,
        playerVars: {
          autoplay: initialEnabled ? 1 : 0,
          controls: 0,
          disablekb: 1,
          fs: 0,
          modestbranding: 1,
          playsinline: 1,
          rel: 0,
          origin: window.location.origin,
        },
        events: {
          onReady: (ev) => {
            if (cancelled) return;
            readyRef.current = true;
            ev.target.setVolume(volumeRef.current);
            const t = ev.target.getVideoData?.()?.title;
            if (t) setNowTitle(t);
            if (enabledRef.current) {
              ev.target.playVideo();
              // Nếu trình duyệt chặn autoplay khi chưa có thao tác đầu tiên, tự phát ngay ở cú click/phím đầu tiên
              setTimeout(() => {
                if (cancelled || !enabledRef.current || !playerRef.current) return;
                const st = playerRef.current.getPlayerState?.();
                if (st !== 1 && st !== 3) {
                  armGestureAutoplay();
                }
              }, 1200);
            }
          },
          onStateChange: (ev) => {
            if (cancelled) return;
            const t = ev.target.getVideoData?.()?.title;
            if (t) setNowTitle(t);
            if (ev.data === 1) {
              setIsPlaying(true);
              setNeedsGesture(false);
            } else if (ev.data === 2) {
              setIsPlaying(false);
            } else if (ev.data === 0) {
              // Hết bài → tự động chuyển sang bài kế tiếp trong danh sách 5 link
              const next = (trackIdxRef.current + 1) % YOUTUBE_PLAYLIST.length;
              setTrackIdx(next);
              trackIdxRef.current = next;
              savePref(enabledRef.current, next, volumeRef.current);
              ev.target.loadVideoById(YOUTUBE_PLAYLIST[next].id);
            }
          },
          onError: () => {
            if (cancelled || !enabledRef.current || !playerRef.current) return;
            const next = (trackIdxRef.current + 1) % YOUTUBE_PLAYLIST.length;
            setTrackIdx(next);
            trackIdxRef.current = next;
            playerRef.current.loadVideoById(YOUTUBE_PLAYLIST[next].id);
          },
        },
      });
      playerRef.current = player;
    });

    return () => {
      cancelled = true;
      gestureCleanup?.();
      try {
        playerRef.current?.destroy();
      } catch { /* ignore */ }
      playerRef.current = null;
      readyRef.current = false;
    };
  }, []);

  function togglePlay() {
    const nextEnabled = !enabled;
    setEnabled(nextEnabled);
    enabledRef.current = nextEnabled;
    savePref(nextEnabled, trackIdx, volume);
    if (!readyRef.current || !playerRef.current) return;
    if (nextEnabled) {
      playerRef.current.setVolume(volume);
      playerRef.current.playVideo();
      setNeedsGesture(false);
    } else {
      playerRef.current.pauseVideo();
      setIsPlaying(false);
      setNeedsGesture(false);
    }
  }

  function selectTrack(idx: number) {
    const normalized = (idx + YOUTUBE_PLAYLIST.length) % YOUTUBE_PLAYLIST.length;
    setTrackIdx(normalized);
    trackIdxRef.current = normalized;
    setEnabled(true);
    enabledRef.current = true;
    savePref(true, normalized, volume);
    setNowTitle("");
    if (readyRef.current && playerRef.current) {
      playerRef.current.setVolume(volume);
      playerRef.current.loadVideoById(YOUTUBE_PLAYLIST[normalized].id);
    }
  }

  function changeVolume(v: number) {
    setVolume(v);
    volumeRef.current = v;
    savePref(enabled, trackIdx, v);
    if (readyRef.current && playerRef.current) {
      playerRef.current.setVolume(v);
    }
  }

  const currentTrack = YOUTUBE_PLAYLIST[trackIdx];

  return (
    <div ref={wrapRef} style={{ position: "relative" }}>
      {/* Hidden YouTube player container giữ nhạc phát xuyên suốt mọi trang */}
      <div
        style={{
          position: "fixed",
          width: 1,
          height: 1,
          bottom: 0,
          right: 0,
          opacity: 0.001,
          pointerEvents: "none",
          overflow: "hidden",
        }}
        aria-hidden="true"
      >
        <div ref={hostRef} />
      </div>

      <button
        type="button"
        className={`topbar-tool-btn${enabled && isPlaying ? " is-active" : ""}`}
        onClick={() => setOpen((o) => !o)}
        title={enabled ? `Đang bật nhạc chill (${nowTitle || currentTrack.label})` : "Nhạc chill đang tắt"}
        aria-label="Nhạc chill tập trung"
      >
        <span>{enabled ? (isPlaying ? "Đang phát" : "Nhạc") : "Nhạc"}</span>
        {enabled && isPlaying && (
          <span className="chill-eq" aria-hidden="true">
            <i /><i /><i />
          </span>
        )}
      </button>

      {open && (
        <div className="topbar-tool-popover" style={{ width: 295 }} role="region" aria-label="Trình phát nhạc chill">
          <div className="row" style={{ justifyContent: "space-between", marginBottom: 8 }}>
            <strong style={{ fontSize: 13 }}>Nhạc Chill YouTube</strong>
            <button type="button" className={`sm ${enabled ? "danger" : "primary"}`} onClick={togglePlay}>
              {enabled ? "Tắt nhạc" : "Bật nhạc"}
            </button>
          </div>

          <div
            style={{
              padding: "7px 9px",
              borderRadius: 8,
              background: "var(--panel-alt)",
              border: "1px solid var(--line)",
              marginBottom: 8,
              fontSize: 12,
            }}
          >
            <div style={{ fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {nowTitle || currentTrack.label}
            </div>
            <div className="row" style={{ justifyContent: "space-between", marginTop: 6 }}>
              <div className="row" style={{ gap: 4 }}>
                <button type="button" className="sm" onClick={() => selectTrack(trackIdx - 1)} title="Bài trước" aria-label="Bài trước">Trước</button>
                <button type="button" className="sm" onClick={() => selectTrack(trackIdx + 1)} title="Bài tiếp theo" aria-label="Bài tiếp theo">Sau</button>
              </div>
              <a href={currentTrack.url} target="_blank" rel="noopener noreferrer" style={{ fontSize: 11.5 }}>
                Mở YouTube
              </a>
            </div>
            {needsGesture && enabled && (
              <div className="muted" style={{ fontSize: 11, marginTop: 4 }}>
                Trình duyệt chờ thao tác đầu tiên — nhấn bất kỳ đâu hoặc chọn bài để phát.
              </div>
            )}
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: 4, marginBottom: 10 }}>
            {YOUTUBE_PLAYLIST.map((t, i) => (
              <button
                key={t.id}
                type="button"
                className={`sm${trackIdx === i ? " primary" : ""}`}
                style={{ justifyContent: "space-between", width: "100%" }}
                onClick={() => selectTrack(i)}
              >
                <span>{trackIdx === i && isPlaying ? "Đang phát: " : ""}{t.label}</span>
                <span style={{ fontSize: 10.5, opacity: 0.78 }}>{t.id}</span>
              </button>
            ))}
          </div>

          <label style={{ margin: "4px 0 2px", fontSize: 11.5 }}>Âm lượng ({volume}%)</label>
          <input
            type="range"
            min={0}
            max={100}
            step={5}
            value={volume}
            onChange={(e) => changeVolume(Number(e.target.value))}
            style={{ padding: 0, border: 0 }}
          />
        </div>
      )}
    </div>
  );
}

type TimerMode = "clock" | "pomodoro" | "countdown" | "alarm";
type PomoPhase = "work" | "short" | "long";

const POMO_DURATIONS: Record<PomoPhase, number> = {
  work: 25 * 60,
  short: 5 * 60,
  long: 15 * 60,
};
const POMO_ROUNDS_BEFORE_LONG = 4;

function playChime() {
  if (typeof window === "undefined") return;
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const notes = [523.25, 659.25, 783.99, 1046.5];
    notes.forEach((f, idx) => {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      const t0 = ctx.currentTime + idx * 0.14;
      osc.type = "sine";
      osc.frequency.setValueAtTime(f, t0);
      g.gain.setValueAtTime(0.001, t0);
      g.gain.linearRampToValueAtTime(0.14, t0 + 0.03);
      g.gain.exponentialRampToValueAtTime(0.001, t0 + 0.55);
      osc.connect(g);
      g.connect(ctx.destination);
      osc.start(t0);
      osc.stop(t0 + 0.6);
    });
    setTimeout(() => void ctx.close().catch(() => undefined), 1300);
  } catch { /* ignore */ }
}

function fmtMmSs(totalSec: number): string {
  const s = Math.max(0, Math.floor(totalSec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
}

/** Đồng hồ trên topbar: bình thường chỉ hiện HH:MM:SS, bấm vào mở các chế độ Pomodoro (tự nhảy đúng lộ trình), Đếm ngược, Hẹn giờ. */
export function ClockTimerWidget() {
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<TimerMode>("clock");
  const [nowStr, setNowStr] = useState("--:--:--");
  const [dateStr, setDateStr] = useState("");
  const [alertBanner, setAlertBanner] = useState("");

  // Pomodoro chuẩn: 4 × (25p Làm việc → 5p Nghỉ ngắn), sau phiên thứ 4 → 15p Nghỉ dài → quay lại phiên 1
  const [pomoPhase, setPomoPhase] = useState<PomoPhase>("work");
  const [pomoRound, setPomoRound] = useState(1); // 1..4
  const [pomoSec, setPomoSec] = useState(POMO_DURATIONS.work);
  const [pomoRunning, setPomoRunning] = useState(false);
  const pomoStateRef = useRef<{ phase: PomoPhase; round: number }>({ phase: "work", round: 1 });
  useEffect(() => {
    pomoStateRef.current = { phase: pomoPhase, round: pomoRound };
  }, [pomoPhase, pomoRound]);

  // Countdown
  const [cdMin, setCdMin] = useState(10);
  const [cdSecLeft, setCdSecLeft] = useState(10 * 60);
  const [cdRunning, setCdRunning] = useState(false);

  // Alarm
  const [alarmTime, setAlarmTime] = useState("");
  const [alarmNote, setAlarmNote] = useState("");
  const [alarmEnabled, setAlarmEnabled] = useState(false);
  const alarmFiredRef = useRef("");

  const wrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  // Tick 1s cho đồng hồ & hẹn giờ
  useEffect(() => {
    const tick = () => {
      const d = new Date();
      const hhmmss = d.toLocaleTimeString("vi-VN", {
        timeZone: "Asia/Ho_Chi_Minh",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hour12: false,
      });
      setNowStr(hhmmss);
      setDateStr(
        d.toLocaleDateString("vi-VN", {
          timeZone: "Asia/Ho_Chi_Minh",
          weekday: "long",
          day: "2-digit",
          month: "2-digit",
          year: "numeric",
        }),
      );
      if (alarmEnabled && alarmTime) {
        const hhmm = hhmmss.slice(0, 5);
        const fireKey = `${d.toISOString().slice(0, 10)}_${hhmm}`;
        if (hhmm === alarmTime && alarmFiredRef.current !== fireKey) {
          alarmFiredRef.current = fireKey;
          setAlarmEnabled(false);
          playChime();
          setAlertBanner(`⏰ Hẹn giờ ${alarmTime}${alarmNote ? `: ${alarmNote}` : " đã đến!"}`);
        }
      }
    };
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [alarmEnabled, alarmTime, alarmNote]);

  function advancePomoPhase(notify: boolean) {
    const cur = pomoStateRef.current;
    let nextPhase: PomoPhase = "work";
    let nextRound = cur.round;
    let msg = "";
    if (cur.phase === "work") {
      if (cur.round >= POMO_ROUNDS_BEFORE_LONG) {
        nextPhase = "long";
        msg = `🍅 Hoàn thành đủ ${POMO_ROUNDS_BEFORE_LONG} phiên! Tự động chuyển sang Nghỉ dài 15 phút.`;
      } else {
        nextPhase = "short";
        msg = `🍅 Hết phiên ${cur.round}/${POMO_ROUNDS_BEFORE_LONG}! Tự động chuyển sang Nghỉ ngắn 5 phút.`;
      }
    } else if (cur.phase === "short") {
      nextPhase = "work";
      nextRound = Math.min(POMO_ROUNDS_BEFORE_LONG, cur.round + 1);
      msg = `🍅 Hết giờ nghỉ ngắn! Tự động bắt đầu phiên Làm việc ${nextRound}/${POMO_ROUNDS_BEFORE_LONG} (25 phút).`;
    } else {
      nextPhase = "work";
      nextRound = 1;
      msg = `🍅 Hết giờ nghỉ dài! Tự động bắt đầu chu kỳ mới — Phiên 1/${POMO_ROUNDS_BEFORE_LONG} (25 phút).`;
    }
    pomoStateRef.current = { phase: nextPhase, round: nextRound };
    setPomoPhase(nextPhase);
    setPomoRound(nextRound);
    setPomoSec(POMO_DURATIONS[nextPhase]);
    if (notify) {
      playChime();
      setAlertBanner(msg);
    }
  }

  // Pomodoro tick: hết giờ tự động chuyển sang chặng kế tiếp và chạy tiếp liên tục
  useEffect(() => {
    if (!pomoRunning) return;
    const id = setInterval(() => {
      setPomoSec((prev) => {
        if (prev <= 1) {
          advancePomoPhase(true);
          return POMO_DURATIONS[pomoStateRef.current.phase];
        }
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pomoRunning]);

  useEffect(() => {
    if (!cdRunning) return;
    const id = setInterval(() => {
      setCdSecLeft((prev) => {
        if (prev <= 1) {
          setCdRunning(false);
          playChime();
          setAlertBanner("⏳ Đếm ngược đã hoàn tất!");
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(id);
  }, [cdRunning]);

  const hasActiveTimer = pomoRunning || cdRunning || alarmEnabled;
  const pomoIcon = pomoPhase === "work" ? "Làm" : "Nghỉ";
  const pillText = pomoRunning
    ? `${pomoIcon} ${fmtMmSs(pomoSec)}`
    : cdRunning
      ? fmtMmSs(cdSecLeft)
      : nowStr;

  function setPomoPreset(ph: PomoPhase) {
    setPomoRunning(false);
    setPomoPhase(ph);
    pomoStateRef.current = { phase: ph, round: pomoRound };
    setPomoSec(POMO_DURATIONS[ph]);
  }

  const pomoPhaseLabel =
    pomoPhase === "work"
      ? `Phiên ${pomoRound}/${POMO_ROUNDS_BEFORE_LONG} · Tập trung (25p)`
      : pomoPhase === "short"
        ? `Nghỉ ngắn 5p (sau phiên ${pomoRound}/${POMO_ROUNDS_BEFORE_LONG})`
        : `Nghỉ dài 15p (hoàn thành ${POMO_ROUNDS_BEFORE_LONG}/${POMO_ROUNDS_BEFORE_LONG} phiên)`;

  return (
    <div ref={wrapRef} style={{ position: "relative" }}>
      <button
        type="button"
        className={`topbar-clock-pill${hasActiveTimer ? " is-running" : ""}`}
        onClick={() => setOpen((o) => !o)}
        title="Đồng hồ · Pomodoro · Đếm ngược · Hẹn giờ"
        aria-label="Đồng hồ và hẹn giờ"
      >
        <span>{pillText}</span>
        {alarmEnabled && !pomoRunning && !cdRunning && <span style={{ fontSize: 11 }}>Hẹn</span>}
      </button>

      {alertBanner && (
        <div className="topbar-timer-toast" role="status">
          <span>{alertBanner}</span>
          <button type="button" className="sm" onClick={() => setAlertBanner("")}>Đóng</button>
        </div>
      )}

      {open && (
        <div className="topbar-tool-popover" style={{ width: 295 }} role="region" aria-label="Đồng hồ và bộ đếm">
          <div className="seg-tabs" style={{ marginBottom: 10, width: "100%", justifyContent: "space-between" }}>
            <button type="button" className={`seg-tab${mode === "clock" ? " active" : ""}`} onClick={() => setMode("clock")} style={{ padding: "4px 7px", fontSize: 11.5 }}>Giờ</button>
            <button type="button" className={`seg-tab${mode === "pomodoro" ? " active" : ""}`} onClick={() => setMode("pomodoro")} style={{ padding: "4px 7px", fontSize: 11.5 }}>Pomodoro</button>
            <button type="button" className={`seg-tab${mode === "countdown" ? " active" : ""}`} onClick={() => setMode("countdown")} style={{ padding: "4px 7px", fontSize: 11.5 }}>Đếm ngược</button>
            <button type="button" className={`seg-tab${mode === "alarm" ? " active" : ""}`} onClick={() => setMode("alarm")} style={{ padding: "4px 7px", fontSize: 11.5 }}>Hẹn giờ</button>
          </div>

          {mode === "clock" && (
            <div style={{ textAlign: "center", padding: "10px 4px" }}>
              <div style={{ fontSize: 28, fontWeight: 800, fontVariantNumeric: "tabular-nums", letterSpacing: "0.04em" }}>{nowStr}</div>
              <div className="muted" style={{ marginTop: 4, textTransform: "capitalize" }}>{dateStr}</div>
            </div>
          )}

          {mode === "pomodoro" && (
            <div style={{ textAlign: "center" }}>
              <div className="row" style={{ justifyContent: "center", gap: 4, marginBottom: 6 }}>
                <button type="button" className={`sm${pomoPhase === "work" ? " primary" : ""}`} onClick={() => setPomoPreset("work")}>25p Làm</button>
                <button type="button" className={`sm${pomoPhase === "short" ? " primary" : ""}`} onClick={() => setPomoPreset("short")}>5p Nghỉ</button>
                <button type="button" className={`sm${pomoPhase === "long" ? " primary" : ""}`} onClick={() => setPomoPreset("long")}>15p Nghỉ dài</button>
              </div>
              <div className="muted" style={{ fontSize: 11.5, marginBottom: 2 }}>{pomoPhaseLabel}</div>
              <div style={{ fontSize: 30, fontWeight: 800, fontVariantNumeric: "tabular-nums", margin: "4px 0 8px" }}>
                {fmtMmSs(pomoSec)}
              </div>
              <div className="row" style={{ justifyContent: "center", gap: 6 }}>
                <button type="button" className="sm primary" onClick={() => setPomoRunning((r) => !r)}>
                  {pomoRunning ? "Tạm dừng" : "Bắt đầu"}
                </button>
                <button type="button" className="sm" onClick={() => advancePomoPhase(false)} title="Chuyển ngay sang chặng kế tiếp">
                  Chuyển chặng
                </button>
                <button
                  type="button"
                  className="sm"
                  onClick={() => {
                    setPomoRunning(false);
                    setPomoPhase("work");
                    setPomoRound(1);
                    pomoStateRef.current = { phase: "work", round: 1 };
                    setPomoSec(POMO_DURATIONS.work);
                  }}
                >
                  Đặt lại
                </button>
              </div>
              <div className="muted" style={{ fontSize: 11, marginTop: 8 }}>
                Tự động nhảy: 25p Làm → 5p Nghỉ (×4) → 15p Nghỉ dài
              </div>
            </div>
          )}

          {mode === "countdown" && (
            <div style={{ textAlign: "center" }}>
              <div className="row" style={{ justifyContent: "center", gap: 4, marginBottom: 8 }}>
                {[5, 10, 15, 30].map((m) => (
                  <button
                    key={m}
                    type="button"
                    className={`sm${cdMin === m && !cdRunning ? " primary" : ""}`}
                    onClick={() => {
                      setCdRunning(false);
                      setCdMin(m);
                      setCdSecLeft(m * 60);
                    }}
                  >
                    {m}p
                  </button>
                ))}
              </div>
              <div className="row" style={{ justifyContent: "center", gap: 6, marginBottom: 8 }}>
                <input
                  type="number"
                  min={1}
                  max={180}
                  value={cdMin}
                  onChange={(e) => {
                    const v = Math.max(1, Math.min(180, Number(e.target.value) || 1));
                    setCdMin(v);
                    if (!cdRunning) setCdSecLeft(v * 60);
                  }}
                  style={{ width: 70, textAlign: "center", padding: "4px 6px" }}
                />
                <span className="muted">phút</span>
              </div>
              <div style={{ fontSize: 28, fontWeight: 800, fontVariantNumeric: "tabular-nums", marginBottom: 8 }}>
                {fmtMmSs(cdSecLeft)}
              </div>
              <div className="row" style={{ justifyContent: "center", gap: 6 }}>
                <button type="button" className="sm primary" onClick={() => setCdRunning((r) => !r)}>
                  {cdRunning ? "Tạm dừng" : "Bắt đầu"}
                </button>
                <button
                  type="button"
                  className="sm"
                  onClick={() => {
                    setCdRunning(false);
                    setCdSecLeft(cdMin * 60);
                  }}
                >
                  Đặt lại
                </button>
              </div>
            </div>
          )}

          {mode === "alarm" && (
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <div>
                <label style={{ marginTop: 0 }}>Giờ hẹn (HH:MM)</label>
                <input type="time" value={alarmTime} onChange={(e) => setAlarmTime(e.target.value)} />
              </div>
              <div>
                <label style={{ marginTop: 0 }}>Lời nhắc (tùy chọn)</label>
                <input
                  value={alarmNote}
                  onChange={(e) => setAlarmNote(e.target.value)}
                  placeholder="Vd: Họp daily, check build..."
                />
              </div>
              <button
                type="button"
                className={`sm ${alarmEnabled ? "danger" : "primary"}`}
                disabled={!alarmTime}
                onClick={() => {
                  alarmFiredRef.current = "";
                  setAlarmEnabled((e) => !e);
                }}
              >
                {alarmEnabled ? `Hủy hẹn giờ (${alarmTime})` : "Bật hẹn giờ"}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
