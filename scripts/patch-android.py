#!/usr/bin/env python3
"""Patch the Capacitor-generated Android project (idempotent).

Environment:
  ANDROID_DIR   Android project folder (default: android)
  PUBLIC_URL    Public web URL, e.g. https://user.github.io/BingoCollab/ ; used for https deep links
  VERSION_CODE  Integer versionCode (default: keep)
  VERSION_NAME  versionName (default: keep)

Adds: permissions, bingolive://r/{code} and https://<host><prefix>/r/{code} intent filters,
and the app version. Note: https links are not auto-verified (GitHub Pages project sites cannot
host /.well-known/assetlinks.json), so Android may ask the user to pick the app.
"""
import os
import re
import sys
from pathlib import Path
from urllib.parse import urlparse

root = Path(os.environ.get("ANDROID_DIR", "android"))
manifest_path = root / "app/src/main/AndroidManifest.xml"
MARKER = "bingo-live:patched"

PERMISSIONS = [
    "android.permission.INTERNET",
    "android.permission.VIBRATE",
    "android.permission.WAKE_LOCK",
    "android.permission.POST_NOTIFICATIONS",
]


def patch_manifest() -> None:
    text = manifest_path.read_text(encoding="utf-8")
    if MARKER in text:
        print("manifest already patched")
        return

    # Permissions
    perms = "".join(
        f'    <uses-permission android:name="{p}" />\n'
        for p in PERMISSIONS
        if p not in text
    )
    text = text.replace("</manifest>", perms + "</manifest>", 1)

    # Deep links
    filters = [
        '<intent-filter>\n'
        '                <action android:name="android.intent.action.VIEW" />\n'
        '                <category android:name="android.intent.category.DEFAULT" />\n'
        '                <category android:name="android.intent.category.BROWSABLE" />\n'
        '                <data android:scheme="bingolive" />\n'
        '            </intent-filter>'
    ]
    public_url = os.environ.get("PUBLIC_URL", "")
    if public_url:
        u = urlparse(public_url)
        if u.hostname:
            prefix = u.path.rstrip("/") + "/r/"
            filters.append(
                '<intent-filter>\n'
                '                <action android:name="android.intent.action.VIEW" />\n'
                '                <category android:name="android.intent.category.DEFAULT" />\n'
                '                <category android:name="android.intent.category.BROWSABLE" />\n'
                f'                <data android:scheme="https" android:host="{u.hostname.lower()}"'
                f' android:pathPrefix="{prefix}" />\n'
                '            </intent-filter>'
            )
    block = f"\n            <!-- {MARKER} -->\n            " + "\n            ".join(filters) + "\n        "

    # Insert before the closing tag of the launcher activity (MainActivity)
    match = re.search(r"<activity\b[^>]*\.MainActivity[^>]*>.*?(</activity>)", text, re.S)
    if not match:
        sys.exit("MainActivity not found in AndroidManifest.xml")
    text = text[: match.start(1)] + block.lstrip("\n") + text[match.start(1):]
    manifest_path.write_text(text, encoding="utf-8")
    print("manifest patched")


def patch_version() -> None:
    code = os.environ.get("VERSION_CODE")
    name = os.environ.get("VERSION_NAME")
    if not (code or name):
        return
    for candidate in ("app/build.gradle", "app/build.gradle.kts"):
        path = root / candidate
        if not path.exists():
            continue
        text = path.read_text(encoding="utf-8")
        if code:
            text, n = re.subn(r"versionCode(\s*=?\s*)\d+", rf"versionCode\g<1>{code}", text)
            if not n:
                print("warning: versionCode not found", file=sys.stderr)
        if name:
            text, n = re.subn(r'versionName(\s*=?\s*)"[^"]*"', rf'versionName\g<1>"{name}"', text)
            if not n:
                print("warning: versionName not found", file=sys.stderr)
        path.write_text(text, encoding="utf-8")
        print(f"version patched in {candidate}")
        return
    sys.exit("app/build.gradle(.kts) not found")


if __name__ == "__main__":
    if not manifest_path.exists():
        sys.exit(f"{manifest_path} not found: run `npx cap add android` first")
    patch_manifest()
    patch_version()
