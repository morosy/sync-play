import React, { useEffect, useMemo, useRef, useState } from "react";
import "./App.css";

// ------------------------------
// YouTube URL → videoId 抽出
// ------------------------------
function extractYouTubeVideoId(urlText: string): string | null {
    try {
        const url = new URL(urlText.trim());

        if (url.hostname === "youtu.be") {
            const id = url.pathname.replace("/", "").trim();
            return id ? id : null;
        }

        const host = url.hostname.replace("www.", "");
        if (host === "youtube.com" || host === "m.youtube.com") {
            const v = url.searchParams.get("v");
            if (v) {
                return v.trim();
            }

            const parts = url.pathname.split("/").filter(Boolean);
            if (parts[0] === "shorts" && parts[1]) {
                return parts[1].trim();
            }
            if (parts[0] === "embed" && parts[1]) {
                return parts[1].trim();
            }
        }

        return null;
    } catch {
        return null;
    }
}

// ------------------------------
// YouTube IFrame API Loader
// ------------------------------
declare global {
    interface Window {
        YT?: any;
        onYouTubeIframeAPIReady?: () => void;
    }
}

function loadYouTubeIframeApi(): Promise<void> {
    return new Promise((resolve, reject) => {
        if (window.YT && window.YT.Player) {
            resolve();
            return;
        }

        const existing = document.querySelector<HTMLScriptElement>(
            'script[src="https://www.youtube.com/iframe_api"]'
        );
        if (existing) {
            const timer = window.setInterval(() => {
                if (window.YT && window.YT.Player) {
                    window.clearInterval(timer);
                    resolve();
                }
            }, 50);

            window.setTimeout(() => {
                window.clearInterval(timer);
                reject(new Error("YouTube IFrame API load timeout"));
            }, 15000);
            return;
        }

        const tag = document.createElement("script");
        tag.src = "https://www.youtube.com/iframe_api";
        tag.async = true;

        window.onYouTubeIframeAPIReady = () => resolve();
        tag.onerror = () => reject(new Error("Failed to load YouTube IFrame API"));

        document.body.appendChild(tag);
    });
}

// ------------------------------
// datetime-local (秒あり) ⇔ Date（ローカル時刻）
// ------------------------------
function pad2(n: number): string {
    return String(n).padStart(2, "0");
}

function toDatetimeLocalString(d: Date): string {
    const y = d.getFullYear();
    const m = pad2(d.getMonth() + 1);
    const day = pad2(d.getDate());
    const hh = pad2(d.getHours());
    const mm = pad2(d.getMinutes());
    const ss = pad2(d.getSeconds());
    return `${y}-${m}-${day}T${hh}:${mm}:${ss}`;
}

function parseLocalDateTime(dt: string): Date | null {
    if (!dt) {
        return null;
    }
    const d = new Date(dt);
    if (Number.isNaN(d.getTime())) {
        return null;
    }
    return d;
}

// ------------------------------
// YouTube oEmbed でプレビュー取得
// 例: https://www.youtube.com/oembed?url=<動画URL>&format=json
// ------------------------------
type PreviewData = {
    title: string;
    thumbnail_url: string;
    author_name?: string;
    provider_name?: string;
};

async function fetchYouTubePreview(url: string): Promise<PreviewData> {
    const endpoint = `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(url)}`;
    const res = await fetch(endpoint);
    if (!res.ok) {
        throw new Error("プレビューの取得に失敗しました。URLが正しいか確認してください。");
    }
    return (await res.json()) as PreviewData;
}

type Screen = "form" | "player";

export default function App() {
    const [screen, setScreen] = useState<Screen>("form");

    // Inputs
    const [url, setUrl] = useState("");
    const [startLocal, setStartLocal] = useState<string>("");
    const [error, setError] = useState<string>("");

    // 保存しておく（再同期で使う）
    const [startDateMs, setStartDateMs] = useState<number | null>(null);
    const [currentVideoId, setCurrentVideoId] = useState<string | null>(null);

    // Preview
    const [preview, setPreview] = useState<PreviewData | null>(null);
    const [previewError, setPreviewError] = useState<string>("");

    // Player refs
    const playerContainerRef = useRef<HTMLDivElement | null>(null);
    const playerRef = useRef<any>(null);

    // Timers
    const [countdownMs, setCountdownMs] = useState<number | null>(null);
    const countdownTimerRef = useRef<number | null>(null);
    const playTimerRef = useRef<number | null>(null);

    const videoId = useMemo(() => extractYouTubeVideoId(url), [url]);

    const resetTimers = () => {
        if (countdownTimerRef.current !== null) {
            window.clearInterval(countdownTimerRef.current);
            countdownTimerRef.current = null;
        }
        if (playTimerRef.current !== null) {
            window.clearTimeout(playTimerRef.current);
            playTimerRef.current = null;
        }
        setCountdownMs(null);
    };

    const cleanupPlayer = () => {
        resetTimers();
        if (playerRef.current) {
            try {
                playerRef.current.destroy();
            } catch {
                // ignore
            }
            playerRef.current = null;
        }
    };

    useEffect(() => {
        if (!startLocal) {
            setStartLocal(toDatetimeLocalString(new Date()));
        }
        return () => cleanupPlayer();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // ------------------------------
    // URL入力 → プレビュー取得（簡易デバウンス）
    // ------------------------------
    useEffect(() => {
        setPreview(null);
        setPreviewError("");

        if (!videoId) {
            return;
        }

        const t = window.setTimeout(async () => {
            try {
                const data = await fetchYouTubePreview(url);
                setPreview(data);
            } catch (e: any) {
                setPreview(null);
                setPreviewError(e?.message ?? "プレビュー取得エラー");
            }
        }, 350);

        return () => window.clearTimeout(t);
    }, [url, videoId]);

    // ------------------------------
    // 時刻調整ボタン
    // ------------------------------
    const setNow = () => {
        setStartLocal(toDatetimeLocalString(new Date()));
    };

    const adjustSeconds = (deltaSec: number) => {
        const d = parseLocalDateTime(startLocal) ?? new Date();
        d.setSeconds(d.getSeconds() + deltaSec);
        setStartLocal(toDatetimeLocalString(d));
    };

    // ------------------------------
    // 同期処理（初回＆再同期で使う）
    // ------------------------------
    const syncToVirtualStart = (t0ms: number) => {
        if (!playerRef.current) {
            return;
        }

        resetTimers();

        const now = Date.now();
        const diffMs = now - t0ms;
        const offsetSec = Math.floor(diffMs / 1000);

        if (offsetSec < 0) {
            // 開始前：カウントダウン → 0秒再生
            const remainMs = -diffMs;
            setCountdownMs(remainMs);

            countdownTimerRef.current = window.setInterval(() => {
                const r = t0ms - Date.now();
                setCountdownMs(r > 0 ? r : 0);
            }, 200);

            playTimerRef.current = window.setTimeout(() => {
                resetTimers();
                try {
                    playerRef.current.seekTo(0, true);
                    playerRef.current.playVideo();
                } catch {
                    // ignore
                }
            }, remainMs);
        } else {
            // 開始後：経過秒に合わせる
            try {
                playerRef.current.seekTo(offsetSec, true);
                playerRef.current.playVideo();
            } catch {
                // ignore
            }
        }
    };

    // ------------------------------
    // 再生開始
    // ------------------------------
    const startPlayback = async () => {
        setError("");

        if (!videoId) {
            setError("YouTubeの有効なURLを入力してください。");
            return;
        }

        const startDate = parseLocalDateTime(startLocal);
        if (!startDate) {
            setError("仮想再生開始時間（日付と時間 秒単位）を入力してください。");
            return;
        }

        const t0ms = startDate.getTime();
        setStartDateMs(t0ms);
        setCurrentVideoId(videoId);

        setScreen("player");

        window.setTimeout(async () => {
            try {
                await loadYouTubeIframeApi();

                if (!playerContainerRef.current) {
                    throw new Error("Player container not found");
                }

                cleanupPlayer();

                playerRef.current = new window.YT.Player(playerContainerRef.current, {
                    videoId,
                    playerVars: {
                        controls: 1,
                        rel: 0,
                        modestbranding: 1,
                        autoplay: 0,
                    },
                    events: {
                        onReady: () => {
                            syncToVirtualStart(t0ms);
                        },
                    },
                });
            } catch (e: any) {
                setError(e?.message ?? "プレイヤーの初期化に失敗しました。");
                setScreen("form");
            }
        }, 0);
    };

    // 再同期ボタン
    const resync = () => {
        if (startDateMs === null) {
            return;
        }
        syncToVirtualStart(startDateMs);
    };

    const backToForm = () => {
        cleanupPlayer();
        setScreen("form");
    };

    const formatCountdown = (ms: number) => {
        const totalSec = Math.ceil(ms / 1000);
        const m = Math.floor(totalSec / 60);
        const s = totalSec % 60;
        return `${m}:${String(s).padStart(2, "0")}`;
    };

    return (
        <div className="page">
            <div className="card">
                <div className="header">
                    <div>
                        <div className="title">同期再生（YouTube / PC前提）</div>
                        <div className="subTitle">
                            「仮想再生開始時間」を基準に、開始前なら待機、開始後なら経過秒から再生します。
                        </div>
                    </div>
                </div>

                {screen === "form" && (
                    <div className="grid">
                        <div className="twoCol">
                            <label className="label">
                                YouTube URL
                                <input
                                    className="input"
                                    value={url}
                                    onChange={(e) => setUrl(e.target.value)}
                                    placeholder="https://www.youtube.com/watch?v=..."
                                />
                                <div className="hint">
                                    判定: {videoId ? <b>OK（videoId: {videoId}）</b> : "未検出"}
                                </div>

                                {/* プレビュー */}
                                {videoId && (preview || previewError) && (
                                    <div style={{ marginTop: 10 }}>
                                        {preview && (
                                            <div className="preview">
                                                <div className="previewThumb">
                                                    <img src={preview.thumbnail_url} alt="thumbnail" />
                                                </div>
                                                <div>
                                                    <div className="previewTitle">{preview.title}</div>
                                                    <div className="previewMeta">
                                                        {preview.author_name ? `作成者: ${preview.author_name}` : ""}
                                                        {preview.provider_name ? ` / ${preview.provider_name}` : ""}
                                                    </div>
                                                    <div className="previewMeta" style={{ marginTop: 6 }}>
                                                        {/* ※URLを貼るだけでタイトルとサムネを取得します */}
                                                    </div>
                                                </div>
                                            </div>
                                        )}

                                        {previewError && <div className="error">{previewError}</div>}
                                    </div>
                                )}
                            </label>

                            <label className="label">
                                仮想再生開始時間（ローカル時刻 / 秒単位）
                                <input
                                    className="input"
                                    type="datetime-local"
                                    step={1}
                                    value={startLocal}
                                    onChange={(e) => setStartLocal(e.target.value)}
                                />

                                <div className="timeButtons" style={{ marginTop: 6 }}>
                                    <button className="btn" type="button" onClick={() => adjustSeconds(-60)}>
                                        1分戻る
                                    </button>
                                    <button className="btn" type="button" onClick={() => adjustSeconds(-10)}>
                                        10秒戻る
                                    </button>
                                    <button className="btn btnPrimary" type="button" onClick={setNow}>
                                        現在時刻
                                    </button>
                                    <button className="btn" type="button" onClick={() => adjustSeconds(+10)}>
                                        10秒進む
                                    </button>
                                    <button className="btn" type="button" onClick={() => adjustSeconds(+60)}>
                                        1分進む
                                    </button>
                                </div>

                                <div className="hint">
                                    「現在時刻」は入力欄に“今”をセット。±ボタンは入力値を基準に調整します。
                                </div>
                            </label>
                        </div>

                        {error && <div className="error">{error}</div>}

                        <div className="row">
                            <button className="btn btnPrimary" onClick={startPlayback} disabled={!videoId}>
                                再生画面へ
                            </button>
                        </div>

                        <div className="hint">
                            ※ PC前提（Chrome/Edge想定）。再生枠は常に16:9で、動画は枠いっぱいに拡大表示します。
                        </div>
                    </div>
                )}

                {screen === "player" && (
                    <div className="playerWrap">
                        {countdownMs !== null && countdownMs > 0 && (
                            <div className="countdown">
                                開始まで: <b>{formatCountdown(countdownMs)}</b>
                                <div className="hint" style={{ marginTop: 4 }}>
                                    開始時刻になると 0秒から再生します。
                                </div>
                            </div>
                        )}

                        <div className="playerBox">
                            <div ref={playerContainerRef} />
                        </div>

                        <div className="row">
                            <button className="btn btnDanger" onClick={backToForm}>
                                終了（初期画面に戻る）
                            </button>
                            <button className="btn btnPrimary" onClick={resync} disabled={startDateMs === null || !currentVideoId}>
                                再同期
                            </button>
                        </div>

                        {error && <div className="error">{error}</div>}
                    </div>
                )}
            </div>
        </div>
    );
}
