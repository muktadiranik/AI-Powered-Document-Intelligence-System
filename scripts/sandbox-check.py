"""Run through Docker stdin: verify actual child restrictions, independently of HTTP mocks."""

import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path

CHILD = '''
import json, socket, sys
from pathlib import Path
from document_processor.contracts import Limits
from document_processor.sandbox import restrict_child
scratch=Path(sys.argv[1]); source=scratch/'source'
limits=Limits(max_file_bytes=10000,max_pages=1000,max_decompressed_bytes=1000000,max_zip_entries=1000,max_compression_ratio=200,max_rows=500000,max_columns=512,max_sheets=100,max_cells=5000000,rows_per_unit=500,max_pixels=40000000,max_artifact_bytes=4096,max_cell_chars=32768,duration_ms=1000,memory_bytes=268435456)
restrict_child(source,scratch,limits)
checks={}
try: socket.socket(); checks['networkDenied']=False
except PermissionError: checks['networkDenied']=True
try: Path('/proc/1/environ').read_bytes(); checks['parentEnvironmentDenied']=False
except PermissionError: checks['parentEnvironmentDenied']=True
try: Path('/tmp/forbidden-write').write_text('x'); checks['outsideWriteDenied']=False
except PermissionError: checks['outsideWriteDenied']=True
try: allocation=bytearray(300*1024*1024); checks['memoryBounded']=False
except MemoryError: checks['memoryBounded']=True
checks['sourceReadable']=source.read_text()=='synthetic'
(scratch/'result').write_text('bounded')
checks['scratchWritable']=(scratch/'result').read_text()=='bounded'
print(json.dumps(checks),flush=True)
if sys.argv[2]=='cpu':
    while True: pass
if sys.argv[2]=='file':
    with (scratch/'large').open('wb') as output: output.write(b'x'*5000)
'''


def main() -> None:
    """Test OS enforcement in disposable children, with no inherited service credentials."""
    assert sys.platform == "linux", "Run this check inside the document-processor Docker container"
    env = {"PATH": os.environ["PATH"], "PYTHONDONTWRITEBYTECODE": "1"}
    with tempfile.TemporaryDirectory(prefix="sandbox-check-") as name:
        scratch = Path(name)
        (scratch / "source").write_text("synthetic")
        result = subprocess.run([sys.executable, "-c", CHILD, name, "normal"], env=env, capture_output=True, timeout=10, check=True)
        checks = json.loads(result.stdout)
        assert all(checks.values()), checks
        cpu = subprocess.run([sys.executable, "-c", CHILD, name, "cpu"], env=env, capture_output=True, timeout=5, check=False)
        assert cpu.returncode != 0, "CPU limit was not enforced"
        file = subprocess.run([sys.executable, "-c", CHILD, name, "file"], env=env, capture_output=True, timeout=5, check=False)
        assert file.returncode != 0, "File output limit was not enforced"
        checks.update(cpuBounded=True, outputFileBounded=True)
        print(json.dumps({"sandboxChecks": checks}))


if __name__ == "__main__":
    main()
