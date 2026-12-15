"""Sample actual sandbox/Tesseract processes without exposing source capabilities."""

import argparse
import json
import subprocess
import time
from datetime import UTC, datetime
from pathlib import Path

PROBE = r"""
import json
from pathlib import Path
units, ocr = [], []
for path in Path('/proc').iterdir():
    if not path.name.isdigit():
        continue
    try:
        args = (path / 'cmdline').read_bytes().split(b'\0')
        rss = next((int(line.split()[1])*1024 for line in (path / 'status').read_text().splitlines() if line.startswith('VmRSS:')), 0)
        if b'document_processor.unit_runner' in args:
            scratch = Path(args[-2].decode())
            options = json.loads((scratch / 'request.json').read_text())['options']
            units.append({'pid':int(path.name), 'rssBytes':rss, 'kind':options['kind'], 'ordinal':options.get('ordinal')})
        elif args and args[0].split(b'/')[-1] == b'tesseract':
            ocr.append({'pid':int(path.name), 'rssBytes':rss})
    except (OSError, ValueError, KeyError):
        pass
print(json.dumps({'units':units, 'ocr':ocr, 'cgroupBytes':int(Path('/sys/fs/cgroup/memory.current').read_text())}))
"""


def main() -> None:
    """Observe a benchmark until its report finishes, with a finite wall-clock limit."""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--report", type=Path, required=True)
    parser.add_argument("--seconds", type=int, default=3600)
    args = parser.parse_args()
    if args.seconds < 1 or args.seconds > 21600:
        parser.error("Duration must be between 1 and 21600 seconds")
    until = time.monotonic() + args.seconds
    output = args.report.parent / "children.jsonl"
    with output.open("a", encoding="utf-8") as log:
        while time.monotonic() < until:
            try:
                report = json.loads(args.report.read_text(encoding="utf-8"))
                if report.get("finishedAt"):
                    break
                active = next(
                    (
                        case["name"]
                        for case in reversed(report["cases"])
                        if not case.get("finishedAt")
                    ),
                    None,
                )
                result = subprocess.run(
                    [
                        "docker",
                        "compose",
                        "exec",
                        "-T",
                        "document-processor",
                        "python",
                        "-c",
                        PROBE,
                    ],
                    capture_output=True,
                    text=True,
                    timeout=10,
                    check=True,
                )
                row = {
                    "at": datetime.now(UTC).isoformat(),
                    "case": active,
                    **json.loads(result.stdout),
                }
            except (OSError, ValueError, subprocess.SubprocessError):
                row = {"at": datetime.now(UTC).isoformat(), "unavailable": True}
            log.write(json.dumps(row) + "\n")
            log.flush()
            time.sleep(3)


if __name__ == "__main__":
    main()
