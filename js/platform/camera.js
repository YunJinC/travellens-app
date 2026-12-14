// Still frames from the rear camera. Drawing a video frame to a canvas makes no shutter sound.

const MAX_EDGE = 1024;
const QUALITY = 0.8;

/** Starts the rear camera in <video> as a live viewfinder. */
export async function openCamera(video) {
  const stream = await navigator.mediaDevices.getUserMedia({
    video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
    audio: false,
  });
  video.muted = true;
  video.playsInline = true;
  video.srcObject = stream;
  try {
    await video.play();
  } catch (e) {
    closeCamera(video);
    throw e;
  }
}

export function closeCamera(video) {
  video.srcObject?.getTracks().forEach((t) => t.stop());
  video.srcObject = null;
}

/** One JPEG frame from the running viewfinder. */
export function snapFrame(video, maxEdge = MAX_EDGE) {
  const { videoWidth: w, videoHeight: h } = video;
  if (!w || !h) throw new Error('카메라 화면을 읽지 못했습니다');
  const scale = Math.min(1, maxEdge / Math.max(w, h));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(w * scale);
  canvas.height = Math.round(h * scale);
  canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
  const dataUrl = canvas.toDataURL('image/jpeg', QUALITY);
  return { mimeType: 'image/jpeg', data: dataUrl.slice(dataUrl.indexOf(',') + 1), dataUrl };
}

/** A picked photo (album) as the same kind of frame; EXIF rotation is applied by the browser. */
export async function fileToFrame(file, maxEdge = MAX_EDGE) {
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  try {
    const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL('image/jpeg', QUALITY);
    return { mimeType: 'image/jpeg', data: dataUrl.slice(dataUrl.indexOf(',') + 1), dataUrl };
  } finally {
    bitmap.close();
  }
}

/** Crops a region (fractions of width/height) out of a data URL as a small JPEG data URL; '' if it fails. */
export async function cropImage(dataUrl, [x1, y1, x2, y2], maxEdge = 240) {
  try {
    const img = new Image();
    img.src = dataUrl;
    await img.decode();
    const sx = Math.round(x1 * img.naturalWidth), sy = Math.round(y1 * img.naturalHeight);
    const sw = Math.max(1, Math.round((x2 - x1) * img.naturalWidth)), sh = Math.max(1, Math.round((y2 - y1) * img.naturalHeight));
    const scale = Math.min(1, maxEdge / Math.max(sw, sh));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(sw * scale));
    canvas.height = Math.max(1, Math.round(sh * scale));
    canvas.getContext('2d').drawImage(img, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', 0.8);
  } catch {
    return '';
  }
}
