#!/usr/bin/env python3
"""Remove an upstream diagnostic that includes the entire OAuth configuration."""
import hashlib
from pathlib import Path

UPSTREAM_SHA256 = "fb9978a5426c6ae6af0c61f7a36c052b9f7db157bb29ce3ea55a9de4f3c6a397"
UNSAFE = b'log.error(`${platformConfig.platform} is not configured correctly. The configuration provided was: ${JSON.stringify(this.config)}`);'
SAFE = b"log.error('Device Access configuration is incomplete. Check the project settings in Starnest.');"


def redact(current):
    original = current.replace(SAFE, UNSAFE) if current.count(SAFE) == 1 else current
    if hashlib.sha256(original).hexdigest() != UPSTREAM_SHA256 or original.count(UNSAFE) != 1:
        raise ValueError("Unexpected Google Device Access plugin source")
    return original.replace(UNSAFE, SAFE)


def apply(path):
    current = path.read_bytes()
    updated = redact(current)
    if updated != current:
        path.write_bytes(updated)


if __name__ == "__main__":
    apply(Path("/var/lib/homebridge/node_modules/homebridge-google-nest-sdm/dist/Platform.js"))
