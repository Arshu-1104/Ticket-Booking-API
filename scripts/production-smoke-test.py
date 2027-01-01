#!/usr/bin/env python3
import base64
import json
import os
import subprocess
import sys
import time
import urllib.error
import urllib.request
import uuid
from datetime import datetime, timezone


API_BASE_URL = os.environ.get(
    "API_BASE_URL", "https://arshitha-tickets.duckdns.org"
).rstrip("/")
REGION = "ap-south-1"
PNG_DATA = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jk8sAAAAASUVORK5CYII=",
    validate=True,
)
active_bookings = set()
token = None


def read_parameter(name):
    result = subprocess.run(
        [
            "aws",
            "ssm",
            "get-parameter",
            "--name",
            name,
            "--with-decryption",
            "--query",
            "Parameter.Value",
            "--output",
            "text",
            "--region",
            REGION,
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    if result.returncode != 0:
        raise RuntimeError(f"Unable to read SSM parameter {name}")
    value = result.stdout.rstrip("\r\n")
    if not value:
        raise RuntimeError(f"SSM parameter {name} is empty")
    return value


def request(method, path, auth_token=None, payload=None):
    headers = {}
    body = None
    if payload is not None:
        body = json.dumps(payload).encode("utf-8")
        headers["Content-Type"] = "application/json"
    if auth_token:
        headers["Authorization"] = f"Bearer {auth_token}"

    req = urllib.request.Request(
        f"{API_BASE_URL}{path}", data=body, headers=headers, method=method
    )
    try:
        with urllib.request.urlopen(req, timeout=15) as response:
            return response.status, response.read()
    except urllib.error.HTTPError as error:
        return error.code, error.read()
    except urllib.error.URLError:
        raise RuntimeError(f"{method} {path} request failed") from None


def expect_status(name, status, expected):
    print(f"{name}: HTTP {status}")
    if status != expected:
        raise RuntimeError(f"{name}: expected HTTP {expected}, got {status}")


def decode_json(body, step):
    try:
        return json.loads(body)
    except (json.JSONDecodeError, UnicodeDecodeError):
        raise RuntimeError(f"{step}: response was not valid JSON") from None


def upload_banner(upload_url):
    req = urllib.request.Request(
        upload_url,
        data=PNG_DATA,
        headers={"Content-Type": "image/png"},
        method="PUT",
    )
    try:
        with urllib.request.urlopen(req, timeout=30) as response:
            return response.status
    except urllib.error.HTTPError as error:
        return error.code
    except urllib.error.URLError:
        raise RuntimeError("S3 banner upload request failed") from None


def wait_for_confirmation(booking_id):
    for _ in range(45):
        status, body = request("GET", "/bookings", token)
        if status != 200:
            expect_status("booking status check", status, 200)
        bookings = decode_json(body, "booking status check").get("bookings", [])
        booking = next(
            (item for item in bookings if str(item.get("id")) == booking_id), None
        )
        if booking and booking.get("status") == "confirmed":
            print(f"worker confirmation: booking {booking_id} is confirmed")
            return
        if booking and booking.get("status") == "cancelled":
            raise RuntimeError(f"booking {booking_id} was cancelled before confirmation")
        time.sleep(1)
    raise RuntimeError(f"worker did not confirm booking {booking_id} within 45 seconds")


def create_booking(event_id):
    status, body = request(
        "POST", "/bookings", token, {"eventId": event_id, "seatNo": 1}
    )
    result = decode_json(body, "booking creation")
    booking = result.get("booking")
    if booking and booking.get("id") is not None:
        active_bookings.add(str(booking["id"]))
    expect_status("booking creation", status, 201)
    return booking


def cancel_booking(booking_id, label):
    status, body = request("POST", f"/bookings/{booking_id}/cancel", token)
    expect_status(label, status, 200)
    booking = decode_json(body, label).get("booking", {})
    if booking.get("status") != "cancelled":
        raise RuntimeError(f"{label}: booking was not cancelled")
    active_bookings.discard(booking_id)


def run():
    global token

    health_status, health_body = request("GET", "/health")
    expect_status("live health", health_status, 200)
    health = decode_json(health_body, "live health")
    if health.get("checks") != {"database": "ok", "redis": "ok"}:
        raise RuntimeError("live health did not report both dependencies healthy")

    admin_email = read_parameter("/ticket-booking/prod/ADMIN_EMAIL")
    admin_password = read_parameter("/ticket-booking/prod/ADMIN_PASSWORD")
    status, body = request(
        "POST",
        "/auth/login",
        payload={"email": admin_email, "password": admin_password},
    )
    expect_status("admin login", status, 200)
    token = decode_json(body, "admin login").get("token")
    if not token:
        raise RuntimeError("admin login response did not contain a token")

    event_name = (
        "LIVE DEMO verification "
        f"{datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%SZ')}-"
        f"{uuid.uuid4().hex[:8]}"
    )
    status, body = request(
        "POST",
        "/events",
        token,
        {"name": event_name, "seatCount": 1},
    )
    expect_status("event creation", status, 201)
    event = decode_json(body, "event creation").get("event", {})
    event_id = event.get("id")
    if event_id is None:
        raise RuntimeError("event creation response did not contain an event id")
    event_id = int(event_id)
    print(f"demo event retained: id={event_id}, name={event_name}")

    status, body = request(
        "POST",
        f"/events/{event_id}/banner-upload",
        token,
        {"contentType": "image/png"},
    )
    expect_status("banner upload URL", status, 200)
    upload = decode_json(body, "banner upload URL")
    banner_key = upload.get("bannerKey")
    upload_url = upload.get("uploadUrl")
    if not banner_key or not upload_url or not banner_key.startswith(
        f"events/{event_id}/"
    ):
        raise RuntimeError("banner upload response was incomplete")

    upload_status = upload_banner(upload_url)
    expect_status("S3 banner upload", upload_status, 200)
    print(f"banner object retained: {banner_key}")

    status, body = request("GET", "/events")
    expect_status("event listing", status, 200)
    listed = decode_json(body, "event listing").get("events", [])
    if not any(
        int(item.get("id", -1)) == event_id and item.get("bannerKey") == banner_key
        for item in listed
    ):
        raise RuntimeError("event listing did not show the uploaded banner")

    booking = create_booking(event_id)
    booking_id = str(booking["id"])

    duplicate_status, duplicate_body = request(
        "POST", "/bookings", token, {"eventId": event_id, "seatNo": 1}
    )
    duplicate = decode_json(duplicate_body, "duplicate booking")
    duplicate_booking = duplicate.get("booking")
    if duplicate_booking and duplicate_booking.get("id") is not None:
        active_bookings.add(str(duplicate_booking["id"]))
    expect_status("duplicate seat rejected", duplicate_status, 409)

    wait_for_confirmation(booking_id)
    cancel_booking(booking_id, "booking cancellation")

    rebooked = create_booking(event_id)
    rebooked_id = str(rebooked["id"])
    wait_for_confirmation(rebooked_id)
    cancel_booking(rebooked_id, "final booking cleanup")

    print(
        "PRODUCTION_SMOKE_TEST_PASS: banner uploaded, duplicate seat rejected, "
        "worker confirmed rebooking, and no active test bookings remain"
    )


if __name__ == "__main__":
    try:
        run()
    except RuntimeError as error:
        print(f"PRODUCTION_SMOKE_TEST_FAIL: {error}", file=sys.stderr)
        raise SystemExit(1) from None
    finally:
        if token:
            for booking_id in sorted(active_bookings):
                cancel_booking(booking_id, "failure-path booking cleanup")
