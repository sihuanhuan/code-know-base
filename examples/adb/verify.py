#!/usr/bin/python3
"""Opt-in delivery.verify adapter. Only validates the specified Android boot checks."""

import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
from datetime import datetime, timezone

BASE = Path(__file__).resolve().parent
ADB = BASE / "platform-tools" / "adb"
CONFIG = BASE / "verify.json"
EVIDENCE = BASE / "evidence"
CHECKS = ("ADB 设备在线", "Android 系统启动完成")


def require(value):
    if not value:
        raise ValueError("invalid verification request")


def trusted(path, directory=False):
    info = path.lstat()
    require(path.resolve(strict=True) == path)
    require(info.st_uid in (0, os.getuid()) and not info.st_mode & 0o022)
    if directory:
        require(stat.S_ISDIR(info.st_mode))
    else:
        require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1)


def read_property(serial, args):
    # All command words come from constants below, never from request text.
    result = subprocess.run(
        [str(ADB), "-H", "127.0.0.1", "-P", "5037", "-s", serial, *args],
        stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
        timeout=4, check=True, shell=False, env={"PATH": "/usr/bin:/bin", "LC_ALL": "C"},
    )
    require(len(result.stdout) <= 1024)
    return result.stdout.decode("utf-8").rstrip("\r\n")


def verify():
    require(len(sys.argv) == 1)
    raw = sys.stdin.buffer.read(131073)
    require(len(raw) <= 131072)
    req = json.loads(raw)
    require(set(req) == {"protocol", "step", "repoId", "taskId", "snapshotId", "approvalId",
                         "root", "hash", "projects", "device", "previous", "acceptance"})
    require(req["protocol"] == 1 and req["step"] == "verify")
    for key in ("repoId", "taskId", "snapshotId", "approvalId", "device"):
        require(re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}", req[key]))
    require(re.fullmatch(r"[0-9a-f]{64}", req["hash"]))
    require(sorted(req["acceptance"]) == sorted(CHECKS))
    require(set(req["previous"]) == {"commit", "build", "download", "flash"})
    for receipt in req["previous"].values():
        require(receipt["reference"] and receipt.get("passed", True) is True)

    trusted(BASE, True)
    trusted(CONFIG)
    require(CONFIG.stat().st_size <= 16384)
    cfg = json.loads(CONFIG.read_bytes())
    require(set(cfg) == {"enabled", "repoId", "device", "serial", "model", "fingerprint",
                         "changeHash", "flashReference"})
    require(cfg["enabled"] is True)
    require(req["repoId"] == cfg["repoId"] and req["device"] == cfg["device"])
    require(req["hash"] == cfg["changeHash"])
    require(req["previous"]["flash"]["reference"] == cfg["flashReference"])
    serial = cfg["serial"]
    require(re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}", serial))
    for key in ("model", "fingerprint"):
        require(isinstance(cfg[key], str) and cfg[key].strip() and cfg[key].isprintable())
    trusted(ADB.parent, True)
    trusted(ADB)
    trusted(EVIDENCE, True)
    require(not EVIDENCE.stat().st_mode & 0o077)

    # Serialize this installation. Reserve one evidence file per approval, even on failure.
    lock = os.open(EVIDENCE, os.O_DIRECTORY | os.O_RDONLY)
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        name = hashlib.sha256(req["approvalId"].encode()).hexdigest() + ".json"
        with (EVIDENCE / name).open("x", encoding="utf-8") as report:
            record = {key: req[key] for key in ("repoId", "taskId", "snapshotId", "approvalId", "hash", "device")}
            record.update(flashReference=cfg["flashReference"], passed=False,
                          time=datetime.now(timezone.utc).isoformat(), checks={})
            try:
                for key, args, expected in (
                    ("online", ("get-state",), "device"),
                    ("model", ("shell", "getprop", "ro.product.model"), cfg["model"]),
                    ("build", ("shell", "getprop", "ro.build.fingerprint"), cfg["fingerprint"]),
                    ("boot", ("shell", "getprop", "sys.boot_completed"), "1"),
                ):
                    record["checks"][key] = read_property(serial, args) == expected
                    require(record["checks"][key])
                record["passed"] = True
            finally:
                json.dump(record, report, ensure_ascii=False)
                report.flush()
                os.fsync(report.fileno())
    finally:
        os.close(lock)

    return {"summary": "ADB 在线，型号与构建匹配，系统启动完成。仅覆盖启动检查。",
            "passed": True, "reference": "adb/" + name, "evidence": ["evidence/" + name]}


if __name__ == "__main__":
    os.umask(0o077)
    try:
        print(json.dumps(verify(), ensure_ascii=True))
    except Exception:
        # Never echo a device serial, command output, paths or raw input to the service.
        sys.exit(1)
