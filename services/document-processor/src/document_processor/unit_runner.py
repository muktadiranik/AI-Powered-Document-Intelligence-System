"""Single bounded child entrypoint. Receives local paths, never storage credentials."""

import json
import sys
from pathlib import Path

from document_processor.contracts import Limits, UnitOptions
from document_processor.sandbox import restrict_child


def main() -> None:
    """Install controls before importing parsers and write a bounded result file."""
    scratch = Path(sys.argv[1]).resolve()
    request = json.loads((scratch / "request.json").read_text())
    limits = Limits.model_validate(request["limits"])
    source = Path(request["source"]).resolve()
    try:
        restrict_child(source, scratch, limits)
        from document_processor.parsers import process_unit, write_result

        data, warnings_out = process_unit(
            source,
            request["format"],
            UnitOptions.model_validate(request["options"]),
            limits,
            {
                "document_id": request.get("documentId"),
                "unit_id": request.get("unitId"),
                "source_name": request.get("sourceName", source.name),
            },
        )
        write_result(scratch / "artifact.json", data, limits)
        (scratch / "result.json").write_text(
            json.dumps(
                {
                    "status": "succeeded",
                    "warnings": warnings_out,
                    "structure": data if request["options"]["kind"] == "probe" else None,
                }
            )
        )
    except Exception as error:
        from document_processor.policy import ProcessingError

        code = (
            "LIMIT_EXCEEDED"
            if isinstance(error, MemoryError)
            else "SANDBOX_UNAVAILABLE"
            if "SANDBOX_UNAVAILABLE" in str(error)
            else error.code
            if isinstance(error, ProcessingError)
            else "CORRUPT_INPUT"
        )
        message = (
            str(error)
            if isinstance(error, ProcessingError)
            else "Document unit cannot be processed within the configured policy"
        )
        (scratch / "result.json").write_text(
            json.dumps(
                {
                    "status": "failed",
                    "error": {
                        "code": code,
                        "message": message,
                        "retryable": bool(isinstance(error, ProcessingError) and error.retryable),
                    },
                }
            )
        )


if __name__ == "__main__":
    main()
