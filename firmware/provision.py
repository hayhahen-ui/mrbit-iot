"""Local USB setup. Use the Python environment of PlatformIO (pyserial)."""
import argparse
import getpass
import json
import re
import sys
import time
import warnings

import serial


def ask_config():
    device = input("Device-Id: ").strip()
    ssid = input("WiFi SSID: ")
    with warnings.catch_warnings():
        # Do not let getpass fall back to an echoing stdin.
        warnings.simplefilter("error", getpass.GetPassWarning)
        password = getpass.getpass("WiFi password (empty for open WiFi): ")
        token = getpass.getpass("Device token: ")
    if not re.fullmatch(r"[A-Za-z0-9_.-]{1,96}", device):
        raise ValueError
    if not 1 <= len(ssid.encode()) <= 32 or (password and not 8 <= len(password.encode()) <= 63):
        raise ValueError
    if not re.fullmatch(r"[!-~]{8,256}", token) or token == "CHANGE_ME" or "," in token or "\0" in ssid + password:
        raise ValueError
    return dict(op="provision", deviceId=device, ssid=ssid, password=password, token=token)


def provision(port, config):
    line = json.dumps(config, ensure_ascii=False, separators=(",", ":")).encode()
    if len(line) >= 1024:
        raise ValueError
    with serial.Serial(port, 115200, timeout=0.5, write_timeout=3) as usb:
        usb.reset_input_buffer()
        for _ in range(12):
            usb.write(b"MRBIT?\n")
            if usb.read_until(size=128).strip() == b"MRBIT ES3C28P READY":
                break
        else:
            raise RuntimeError("No setup handshake. Check port and reset with both PTT keys held.")
        usb.write(line + b"\n")
        deadline = time.monotonic() + 4
        while time.monotonic() < deadline:
            reply = usb.read_until(size=128).strip()
            if reply == b"MRBIT SAVED":
                return
            if reply == b"MRBIT INVALID":
                break
        raise RuntimeError("No NVS acknowledgement. Check the board before retrying.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("port", help="USB CDC port, e.g. COM7 or /dev/ttyACM0")
    args = parser.parse_args()
    try:
        provision(args.port, ask_config())
    except (ValueError, EOFError, getpass.GetPassWarning):
        sys.exit("Invalid credentials or no private terminal.")
    except (OSError, serial.SerialException):
        sys.exit("USB I/O error.")
    except RuntimeError as exc:
        sys.exit(str(exc))
    print("NVS saved. Check WiFi and WSS on the display.")
