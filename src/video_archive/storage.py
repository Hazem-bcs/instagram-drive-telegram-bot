"""Google Drive adapter, shared by the hosted worker and GitHub workflow."""
import json
import mimetypes
import os
import time
from pathlib import Path

DRIVE_SCOPES = ["https://www.googleapis.com/auth/drive.file"]

def drive_service(credentials_json=None):
    from google.auth.transport.requests import Request as GoogleRequest
    from google.oauth2.credentials import Credentials
    from googleapiclient.discovery import build

    if credentials_json is None:
        credentials_json = json.loads(os.environ["GOOGLE_OAUTH_JSON"])
    creds = Credentials.from_authorized_user_info(credentials_json, scopes=DRIVE_SCOPES)
    if not creds.valid:
        creds.refresh(GoogleRequest())
    return build("drive", "v3", credentials=creds, cache_discovery=False)


def search_existing(service, parent_id: str, filename: str) -> dict | None:
    safe_name = filename.replace("\\", "\\\\").replace("'", "\\'")
    items = service.files().list(
        q=f"'{parent_id}' in parents and name = '{safe_name}' and trashed = false",
        fields="files(id,name,webViewLink),nextPageToken", pageSize=10,
    ).execute().get("files", [])
    return items[0] if items else None


def ensure_public(service, file_id: str) -> None:
    # Publishing the link is an explicit product requirement. The file is viewable by anyone with the link.
    permissions = service.permissions().list(fileId=file_id, fields="permissions(id,type,role)").execute().get("permissions", [])
    if not any(p.get("type") == "anyone" and p.get("role") == "reader" for p in permissions):
        service.permissions().create(fileId=file_id, body={"type": "anyone", "role": "reader"}).execute()


def ensure_folder(service, name: str = "Instagram Videos") -> dict:
    safe = name.replace("\\", "\\\\").replace("'", "\\'")
    results = service.files().list(
        q=f"name = '{safe}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false",
        fields="files(id,name,webViewLink),nextPageToken", pageSize=10,
    ).execute().get("files", [])
    if results:
        folder = results[0]
    else:
        folder = service.files().create(body={"name": name, "mimeType": "application/vnd.google-apps.folder"}, fields="id,name,webViewLink").execute()
    if os.getenv("PUBLIC_FOLDER", "true").lower() == "true":
        ensure_public(service, folder["id"])
    return folder


def upload_video(service, path: Path, filename: str, folder_id: str, *, public: bool = True, byte_rate: int | None = None) -> dict:
    from googleapiclient.http import MediaFileUpload

    mime_type = mimetypes.guess_type(filename)[0] or "application/octet-stream"
    media = MediaFileUpload(str(path), mimetype=mime_type, resumable=True, chunksize=(1024 * 1024 if byte_rate else 8 * 1024 * 1024))
    request = service.files().create(body={"name": filename, "parents": [folder_id]}, media_body=media, fields="id,webViewLink")
    result = None
    uploaded = 0
    started = time.monotonic()
    while result is None:
        status, result = request.next_chunk(num_retries=2)
        if byte_rate:
            uploaded = path.stat().st_size if result is not None else (status.resumable_progress if status else uploaded)
            delay = uploaded / byte_rate - (time.monotonic() - started)
            if delay > 0:
                time.sleep(delay)
    if public:
        ensure_public(service, result["id"])
    return result



class DriveStorage:
    def __init__(self, config):
        self.config = config
        self.service = drive_service(config.google_oauth)
        self.check()

    def check(self):
        return self.service.files().get(
            fileId=self.config.drive_folder_id, fields="id,name").execute()

    def find(self, filename):
        existing = search_existing(self.service, self.config.drive_folder_id, filename)
        if not existing:
            return None
        if self.config.public_files:
            ensure_public(self.service, existing["id"])
        return existing["id"]

    def upload(self, path, filename):
        return upload_video(self.service, path, filename,
                            self.config.drive_folder_id,
                            public=self.config.public_files, byte_rate=self.config.rate_limit)["id"]
