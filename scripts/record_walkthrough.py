"""Record a real browser run using the narration from capture_media.py."""
import asyncio
import json
import subprocess
import sys
import time
from pathlib import Path
from capture_media import (SCENES, MEDIA_DIR, NARRATION_DIR, FRAMES_DIR,
                           async_playwright, run_and_wait_new_incident, set_video_banner)


async def record(url):
    audio = [NARRATION_DIR / (scene["id"] + ".mp3") for scene in SCENES]
    lengths = [float(subprocess.check_output([
        "ffprobe", "-v", "error", "-show_entries", "format=duration",
        "-of", "csv=p=0", str(f)])) for f in audio]
    starts = []
    async with async_playwright() as pw:
        host = await pw.chromium.launch()
        size = {"width": 1600, "height": 1000}
        ctx = await host.new_context(viewport=size, record_video_dir=str(FRAMES_DIR),
                                     record_video_size=size)
        page = await ctx.new_page()
        start = time.monotonic()
        await page.goto(url, wait_until="networkidle")
        await page.wait_for_selector(".scenario-chip")
        await page.add_style_tag(content="""
          .demo-target {outline: 2px solid #60dafa !important; outline-offset: 3px;}
        """)

        async def click(selector):
            await page.evaluate("""() => document.querySelectorAll('.demo-target')
                  .forEach(el => el.classList.remove('demo-target'))""")
            target = page.locator(selector)
            await target.evaluate("el => el.classList.add('demo-target')")
            await target.hover()
            await asyncio.sleep(0.7)
            await target.click()

        async def run():
            await run_and_wait_new_incident(page, lambda: click("#btn-run-incident"))

        for i, scene in enumerate(SCENES):
            await set_video_banner(page, scene["title"])
            starts.append(time.monotonic() - start)
            print(i, starts[-1], flush=True)
            if i == 0:
                await asyncio.sleep(2)
                await run()
                assert await page.inner_text("#stat-saved") == "$4,048/hr"
            elif i == 1:
                await click('[data-scenario-id="canary-db-pool"]')
                await run()
                for n in [1, 3, 4]:
                    await click(f'#step-timeline .step-row[data-step-idx="{n}"]')
                    await asyncio.sleep(2)
            elif i == 2:
                await click('[data-scenario-id="payment-retry-storm"]')
                await click("#toggle-fault")
                await run()
                await click('#step-timeline .step-row[data-step-idx="1"]')
                await asyncio.sleep(3)
                await click("#btn-step-next")
            elif i == 3:
                await click('[data-scenario-id="unsafe-schema-drop"]')
                await click("#toggle-strict")
                await run()
                assert await page.inner_text("#stat-saved") == "$0/hr"
                await click("#dag-node-policy_gate")
                await asyncio.sleep(4)
                await page.locator("#stat-saved").evaluate("el => el.classList.add('demo-target')")
            elif i == 4:
                await click("#toggle-fault")
                await click("#toggle-strict")
                await click("#btn-open-custom")
                await click("#preset-finops")
                await asyncio.sleep(3)
                await run_and_wait_new_incident(page, lambda: click("#btn-submit-custom"))
            else:
                await click("#btn-verify-chain")
                await asyncio.sleep(3)
                for kind in ["otel", "md"]:
                    async with page.expect_download(timeout=8000) as event:
                        await click("#btn-export-" + kind)
                    file = await (await event.value).path()
                    if kind == "otel":
                        assert json.loads(file.read_bytes())["resourceSpans"]
                    else:
                        assert "Simulated rate reduction" in file.read_text(encoding="utf8")
                    await asyncio.sleep(2)
                await click("#btn-step-play")
            await asyncio.sleep(max(1, starts[-1] + lengths[i] + 0.7 - (time.monotonic() - start)))
        await ctx.close()
        video = Path(await page.video.path())
        await host.close()
    (FRAMES_DIR / "recording.json").write_text(json.dumps([video.name, starts]))
    render(video, starts, audio)


def render(video, starts, audio):
    trim = max(0, starts[0] - 0.25)
    args = ["ffmpeg", "-loglevel", "error", "-y", "-ss", str(trim), "-i", str(video)]
    filters = []
    for n, (t, path) in enumerate(zip(starts, audio)):
        args.extend(["-i", str(path)])
        filters.append(f"[{n+1}:a]adelay={round((t-trim)*1000)}:all=1[a{n}]")
    filters.append("".join(f"[a{i}]" for i in range(len(audio))) +
                   f"amix=inputs={len(audio)}:normalize=0[mix]")
    subprocess.run(args + ["-filter_complex", ";".join(filters), "-map", "0:v", "-map", "[mix]",
        "-c:v", "libx264", "-crf", "17", "-preset", "veryfast", "-pix_fmt", "yuv420p",
        "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart",
        str(MEDIA_DIR / "traceguard-live.mp4")], check=True)


if __name__ == "__main__":
    asyncio.run(record(sys.argv[1]))
