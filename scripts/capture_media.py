import asyncio
import json
import subprocess
import sys
from pathlib import Path
import edge_tts
from playwright.async_api import async_playwright

ROOT = Path(r"D:\Earn-D\projects\zyrelyx-traceguard-sre")
MEDIA_DIR = ROOT / "media"
FRAMES_DIR = MEDIA_DIR / "video_frames"
NARRATION_DIR = MEDIA_DIR / "narration"

VOICE = "en-US-AndrewNeural"

# Concise 6-scene narration tuned for ~82–92 seconds total runtime
SCENES = [
    {
        "id": "01_overview",
        "title": "01 / 06 — TraceGuard SRE: Autonomous Multi-Agent SRE & FinOps Control Plane",
        "text": (
            "Meet TraceGuard SRE, a deterministic multi-agent autonomous SRE and FinOps platform deployed live on Google Cloud Run with zero API keys required. "
            "When a runaway multi-agent token loop burns four thousand two hundred dollars per hour, four specialized agents triage, diagnose, remediate, and verify recovery in seconds."
        ),
    },
    {
        "id": "02_dag_replay",
        "title": "02 / 06 — Interactive 4-Agent Execution DAG & Time-Travel Replay Scrubber",
        "text": (
            "On a Canary version 2.14 database pool exhaustion incident streamed over Server-Sent Events, Triage maps the blast radius across checkout-api and Postgres. "
            "Engineers scrub step by step to inspect every deploy diff SHA, tool input, output JSON, and latency."
        ),
    },
    {
        "id": "03_fault_retry",
        "title": "03 / 06 — Fault-Tolerant Tool Retries & Circuit Breaker Recovery",
        "text": (
            "With transient HTTP 503 fault injection enabled during a cascading payment retry storm, RootCauseAgent recovers automatically using exponential backoff "
            "and a CLOSED, OPEN, HALF-OPEN, CLOSED circuit breaker, keeping telemetry flowing under backend stress."
        ),
    },
    {
        "id": "04_policy_gate",
        "title": "04 / 06 — Fail-Closed Policy Engine Blocking Unsafe Production Actions",
        "text": (
            "In this corrupted migration scenario, naive remediations propose dropping a production schema and terminating seventy-five percent of the fleet. "
            "TraceGuard's Fail-Closed Policy Engine hard-blocks both unsafe actions, enforces strict ceilings, and escalates cleanly to on-call."
        ),
    },
    {
        "id": "05_custom_modal",
        "title": "05 / 06 — Live Custom Telemetry JSON Payload Execution",
        "text": (
            "Judges and operators can submit any custom telemetry JSON payload directly in the console or REST API. "
            "Here we inject a custom GPU inference loop burning two thousand eight hundred fifty dollars per hour on vision-ranker-prod."
        ),
    },
    {
        "id": "06_audit_otel",
        "title": "06 / 06 — SHA-256 Hash-Chained Audit Ledger & OpenTelemetry OTLP Export",
        "text": (
            "Every step is cryptographically sealed in a SHA-256 hash chain from genesis to head, where any tamper fails verification immediately. "
            "One click exports OpenTelemetry OTLP JSON spans or a full Postmortem Markdown report. TraceGuard SRE: deterministic, fail-closed autonomous operations."
        ),
    },
]


async def generate_narration():
    NARRATION_DIR.mkdir(parents=True, exist_ok=True)
    durations = {}
    for sc in SCENES:
        out_mp3 = NARRATION_DIR / f"{sc['id']}.mp3"
        comm = edge_tts.Communicate(sc["text"], VOICE, rate="+4%")
        await comm.save(str(out_mp3))
        probe = subprocess.check_output(
            [
                "ffprobe",
                "-v",
                "error",
                "-show_entries",
                "format=duration",
                "-of",
                "default=noprint_wrappers=1:nokey=1",
                str(out_mp3),
            ],
            text=True,
        ).strip()
        durations[sc["id"]] = float(probe)
        print(f"[TTS] {sc['id']}: {durations[sc['id']]:.2f}s")
    total = sum(durations.values()) + len(SCENES) * 0.55
    print(f"[TTS] Estimated total video duration: {total:.2f}s")
    return durations


async def run_and_wait_new_incident(page, click_fn, timeout_ms=20000):
    prev_id = await page.locator("#active-id").text_content()
    await click_fn()
    await page.wait_for_function(
        """(oldId) => {
            const idEl = document.getElementById('active-id');
            const chip = document.getElementById('dag-stream-chip');
            const st = document.getElementById('active-status');
            return (
                idEl && idEl.textContent && idEl.textContent !== oldId &&
                chip && chip.textContent.includes('Complete') &&
                st && !st.textContent.includes('RUNNING')
            );
        }""",
        arg=prev_id,
        timeout=timeout_ms,
    )
    await page.wait_for_timeout(350)


async def set_video_banner(page, title_text: str):
    await page.evaluate(
        """(text) => {
            let bar = document.getElementById('demo-caption-bar');
            if (!bar) {
                bar = document.createElement('div');
                bar.id = 'demo-caption-bar';
                bar.style.position = 'fixed';
                bar.style.left = '0';
                bar.style.right = '0';
                bar.style.bottom = '0';
                bar.style.height = '54px';
                bar.style.background = 'rgba(8, 11, 16, 0.94)';
                bar.style.borderTop = '1px solid #2d3a52';
                bar.style.display = 'flex';
                bar.style.alignItems = 'center';
                bar.style.justifyContent = 'space-between';
                bar.style.padding = '0 32px';
                bar.style.zIndex = '9999';
                bar.style.fontFamily = "'JetBrains Mono', monospace";
                bar.style.fontSize = '17px';
                bar.style.fontWeight = '600';
                bar.style.color = '#eef2f7';
                document.body.appendChild(bar);
            }
            bar.innerHTML = `<span>${text}</span><span style="color:#38bdf8;font-size:14px;">LIVE ON GOOGLE CLOUD RUN · ZERO API KEYS</span>`;
        }""",
        title_text,
    )
    await page.wait_for_timeout(120)


async def capture_browser_assets(base_url: str):
    MEDIA_DIR.mkdir(parents=True, exist_ok=True)
    FRAMES_DIR.mkdir(parents=True, exist_ok=True)
    console_errors = []

    async with async_playwright() as p:
        browser = await p.chromium.launch(headless=True)

        # Pass 1: 4 crisp 1280x800 Devpost / README screenshots
        ctx_ss = await browser.new_context(viewport={"width": 1280, "height": 800})
        page = await ctx_ss.new_page()
        page.on("console", lambda msg: console_errors.append(msg.text) if msg.type == "error" else None)
        page.on("pageerror", lambda err: console_errors.append(str(err)))

        await page.goto(base_url, wait_until="networkidle")
        await page.wait_for_selector("#scenario-strip .scenario-chip")
        await page.wait_for_timeout(350)

        # Screenshot 1: Dashboard overview showing headline Runaway Token Loop ($4,200/hr)
        await page.click('[data-scenario-id="runaway-token-loop"]')
        await run_and_wait_new_incident(page, lambda: page.click("#btn-run-incident"))
        await page.screenshot(path=str(MEDIA_DIR / "01-dashboard-overview.png"), full_page=False)
        print("[SS] Captured 01-dashboard-overview.png")

        # Screenshot 2: Canary DB Pool + Agent DAG Replay inspecting inspect_deploy_diff
        await page.click('[data-scenario-id="canary-db-pool"]')
        await run_and_wait_new_incident(page, lambda: page.click("#btn-run-incident"))
        await page.click('#step-timeline .step-row[data-step-idx="3"]')
        await page.wait_for_timeout(250)
        await page.screenshot(path=str(MEDIA_DIR / "02-agent-dag-replay.png"), full_page=False)
        print("[SS] Captured 02-agent-dag-replay.png")

        # Screenshot 3: Completed Fault Retry + Fail-Closed Policy Gate blocking unsafe schema drop
        await page.click('[data-scenario-id="unsafe-schema-drop"]')
        await page.check("#toggle-fault")
        await page.check("#toggle-strict")
        await run_and_wait_new_incident(page, lambda: page.click("#btn-run-incident"))
        await page.click("#dag-node-policy_gate")
        await page.wait_for_timeout(250)
        await page.screenshot(path=str(MEDIA_DIR / "03-fault-retry-policy-gate.png"), full_page=False)
        print("[SS] Captured 03-fault-retry-policy-gate.png")

        # Screenshot 4: Custom Incident + Verified SHA-256 Chain + OTel/MD Export ready
        await page.uncheck("#toggle-fault")
        await page.uncheck("#toggle-strict")
        await page.click("#btn-open-custom")
        await page.wait_for_timeout(250)
        await run_and_wait_new_incident(page, lambda: page.click("#btn-submit-custom"))
        await page.click("#btn-verify-chain")
        await page.wait_for_timeout(300)
        await page.screenshot(path=str(MEDIA_DIR / "04-custom-incident-otel-audit.png"), full_page=False)
        print("[SS] Captured 04-custom-incident-otel-audit.png")

        await ctx_ss.close()

        # Pass 2: 6 crisp 1920x1080 frames for narrated demo video
        ctx_vid = await browser.new_context(viewport={"width": 1920, "height": 1080})
        vpage = await ctx_vid.new_page()
        vpage.on("console", lambda msg: console_errors.append(msg.text) if msg.type == "error" else None)
        vpage.on("pageerror", lambda err: console_errors.append(str(err)))

        await vpage.goto(base_url, wait_until="networkidle")
        await vpage.wait_for_selector("#scenario-strip .scenario-chip")
        await vpage.wait_for_timeout(350)

        # Frame 1: Runaway Token Loop Overview
        await vpage.click('[data-scenario-id="runaway-token-loop"]')
        await run_and_wait_new_incident(vpage, lambda: vpage.click("#btn-run-incident"))
        await set_video_banner(vpage, SCENES[0]["title"])
        await vpage.screenshot(path=str(FRAMES_DIR / "01_overview.png"), full_page=False)

        # Frame 2: Canary DB Pool DAG & Time-Travel Replay
        await vpage.click('[data-scenario-id="canary-db-pool"]')
        await run_and_wait_new_incident(vpage, lambda: vpage.click("#btn-run-incident"))
        await vpage.click('#step-timeline .step-row[data-step-idx="3"]')
        await set_video_banner(vpage, SCENES[1]["title"])
        await vpage.screenshot(path=str(FRAMES_DIR / "02_dag_replay.png"), full_page=False)

        # Frame 3: Payment Retry Storm with Transient 503 Fault Injection (inspect retried query_metrics)
        await vpage.click('[data-scenario-id="payment-retry-storm"]')
        await vpage.check("#toggle-fault")
        await run_and_wait_new_incident(vpage, lambda: vpage.click("#btn-run-incident"))
        await vpage.click('#step-timeline .step-row[data-step-idx="1"]')
        await set_video_banner(vpage, SCENES[2]["title"])
        await vpage.screenshot(path=str(FRAMES_DIR / "03_fault_retry.png"), full_page=False)

        # Frame 4: Fail-Closed Policy Engine Blocking Unsafe Schema Drop
        await vpage.click('[data-scenario-id="unsafe-schema-drop"]')
        await vpage.check("#toggle-strict")
        await run_and_wait_new_incident(vpage, lambda: vpage.click("#btn-run-incident"))
        await vpage.click("#dag-node-policy_gate")
        await set_video_banner(vpage, SCENES[3]["title"])
        await vpage.screenshot(path=str(FRAMES_DIR / "04_policy_gate.png"), full_page=False)

        # Frame 5: Custom Telemetry Payload Modal Open
        await vpage.uncheck("#toggle-fault")
        await vpage.uncheck("#toggle-strict")
        await vpage.click("#btn-open-custom")
        await set_video_banner(vpage, SCENES[4]["title"])
        await vpage.screenshot(path=str(FRAMES_DIR / "05_custom_modal.png"), full_page=False)

        # Frame 6: Custom Run Completed + Verified SHA-256 Chain
        await run_and_wait_new_incident(vpage, lambda: vpage.click("#btn-submit-custom"))
        await vpage.click("#btn-verify-chain")
        await vpage.wait_for_timeout(300)
        await set_video_banner(vpage, SCENES[5]["title"])
        await vpage.screenshot(path=str(FRAMES_DIR / "06_audit_otel.png"), full_page=False)

        await ctx_vid.close()
        await browser.close()

    if console_errors:
        raise RuntimeError(f"Browser console errors detected: {console_errors}")
    print("[PW] Zero console errors across all captures!")


def build_demo_video(durations: dict):
    out_mp4 = MEDIA_DIR / "traceguard-sre-demo.mp4"
    segment_paths = []
    fps = 30

    for sc in SCENES:
        sid = sc["id"]
        img_path = FRAMES_DIR / f"{sid}.png"
        mp3_path = NARRATION_DIR / f"{sid}.mp3"
        seg_path = FRAMES_DIR / f"seg_{sid}.mp4"
        dur = durations[sid] + 0.55
        total_frames = int(round(dur * fps))

        # Single-frame input (NO -loop 1) + smooth zoompan + clean fade in/out
        vf = (
            f"scale=1920:1080,"
            f"zoompan=z='min(zoom+0.00012,1.028)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d={total_frames}:s=1920x1080:fps={fps},"
            f"fade=t=in:st=0:d=0.3,fade=t=out:st={max(0.4, dur - 0.3):.2f}:d=0.3"
        )

        cmd = [
            "ffmpeg",
            "-y",
            "-i",
            str(img_path),
            "-i",
            str(mp3_path),
            "-vf",
            vf,
            "-af",
            "apad",
            "-t",
            f"{dur:.2f}",
            "-c:v",
            "libx264",
            "-preset",
            "medium",
            "-crf",
            "24",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            "-b:a",
            "128k",
            "-ar",
            "44100",
            "-ac",
            "2",
            str(seg_path),
        ]
        res = subprocess.run(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, text=True)
        if res.returncode != 0:
            raise RuntimeError(f"ffmpeg failed on {sid}: {res.stderr[-800:]}")
        segment_paths.append(seg_path)
        print(f"[VID] Rendered segment {sid} ({dur:.2f}s)")

    concat_file = FRAMES_DIR / "concat.txt"
    concat_file.write_text(
        "\n".join(f"file '{p.as_posix()}'" for p in segment_paths),
        encoding="utf-8",
    )

    res = subprocess.run(
        [
            "ffmpeg",
            "-y",
            "-f",
            "concat",
            "-safe",
            "0",
            "-i",
            str(concat_file),
            "-c:v",
            "libx264",
            "-preset",
            "medium",
            "-crf",
            "24",
            "-pix_fmt",
            "yuv420p",
            "-movflags",
            "+faststart",
            "-c:a",
            "aac",
            "-b:a",
            "128k",
            str(out_mp4),
        ],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.PIPE,
        text=True,
    )
    if res.returncode != 0:
        raise RuntimeError(f"ffmpeg concat failed: {res.stderr[-800:]}")

    probe_json = subprocess.check_output(
        [
            "ffprobe",
            "-v",
            "error",
            "-show_entries",
            "format=duration,size:stream=codec_name,width,height,r_frame_rate",
            "-of",
            "json",
            str(out_mp4),
        ],
        text=True,
    )
    stats = json.loads(probe_json)
    size_mb = int(stats["format"]["size"]) / (1024 * 1024)
    dur_s = float(stats["format"]["duration"])
    print(f"[FFPROBE] {out_mp4}: {dur_s:.2f}s, {size_mb:.2f} MB")
    print(json.dumps(stats, indent=2))


async def main():
    if len(sys.argv) < 2:
        print("Usage: python capture_media.py <BASE_URL>")
        sys.exit(1)
    base_url = sys.argv[1].rstrip("/")
    durations = await generate_narration()
    await capture_browser_assets(base_url)
    build_demo_video(durations)


if __name__ == "__main__":
    asyncio.run(main())
