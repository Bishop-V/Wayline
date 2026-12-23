"""Prints the reason and the crashed thread's frames from an iOS crash report (.ips)."""
import json
import sys

text = open(sys.argv[1]).read()
header, _, body = text.partition("\n")
report = json.loads(body)
images = report.get("usedImages", [])
print(report.get("exception"), report.get("termination", {}).get("indicator"))
for thread in report.get("threads", []):
    if not thread.get("triggered"):
        continue
    frames = thread.get("frames", [])
    print(f"Crashed thread, {len(frames)} frames:")
    for frame in frames[:60]:
        image = images[frame["imageIndex"]].get("name", "?") if frame.get("imageIndex", -1) < len(images) else "?"
        print(f"  {image:30} {frame.get('symbol', hex(frame.get('imageOffset', 0)))}")
