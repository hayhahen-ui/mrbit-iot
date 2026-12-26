"""Build a public ES3C28P image using PlatformIO and the system GTS Root R4."""
import hashlib
import json
import shutil
import ssl
import subprocess
import sys
import tempfile
from pathlib import Path

from platformio.project.config import ProjectConfig

ROOT = Path(__file__).resolve().parent
OUTPUT = ROOT.parent / "web" / "es3c28p"
ROOT_R4 = "349dfa4058c5e263123b398ae795573c4e1313c83fe68f93556cd5e8031b3c7d"


def build(project):
    for folder in ("src", "include"):
        shutil.copytree(ROOT / folder, project / folder,
                        ignore=shutil.ignore_patterns("secrets.h", "gateway_ca_local.h"))
    shutil.copy(ROOT / "platformio.ini", project)
    cert = next(der for der in ssl.create_default_context(cafile="/etc/ssl/certs/ca-certificates.crt").get_ca_certs(binary_form=True)
                if hashlib.sha256(der).hexdigest() == ROOT_R4)
    pem = ssl.DER_cert_to_PEM_cert(cert)
    (project / "include/gateway_ca_local.h").write_text(
        "#define MRBIT_WEB_IMAGE 1\n#define GATEWAY_CA_PEM " + json.dumps(pem) + "\n")
    subprocess.run([sys.executable, "-m", "platformio", "run", "-e", "es3c28p"],
                   cwd=project, check=True)
    return project / ".pio/build/es3c28p"


def package(build_dir):
    framework = Path(ProjectConfig.get_instance().get("platformio", "packages_dir")) / "framework-arduinoespressif32"
    images = [
        (0, build_dir / "bootloader.bin"),
        (0x8000, build_dir / "partitions.bin"),
        (0xE000, framework / "tools/partitions/boot_app0.bin"),
        (0x10000, build_dir / "firmware.bin"),
    ]
    parts = []
    OUTPUT.mkdir(exist_ok=True)
    for offset, path in images:
        data = path.read_bytes()
        if not data or len(data) % 4:
            raise ValueError(path)
        if offset == 0 and (data[0] != 0xE9 or data[3] >> 4 != 4 or data[12:14] != b"\x09\x00"):
            raise ValueError("Expected ESP32-S3 16MB bootloader")
        (OUTPUT / path.name).write_bytes(data)
        parts.append(dict(path=path.name, offset=offset, sha256=hashlib.sha256(data).hexdigest(),
                          md5=hashlib.md5(data, usedforsecurity=False).hexdigest()))
    manifest = dict(name="ES3C28P", flashSize="16MB", builds=[dict(chipFamily="ESP32-S3", parts=parts)])
    (OUTPUT / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as tmp:
        package(build(Path(tmp)))
