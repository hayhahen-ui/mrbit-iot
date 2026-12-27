"""Copy the actual PlatformIO framework's OTA initializer into the clean build."""
from pathlib import Path
from shutil import copyfile

Import("env")  # Provided by PlatformIO/SCons
framework = Path(env.PioPlatform().get_package_dir("framework-arduinoespressif32"))
build = Path(env.subst("$BUILD_DIR"))
build.mkdir(parents=True, exist_ok=True)
copyfile(framework / "tools/partitions/boot_app0.bin", build / "boot_app0.bin")
