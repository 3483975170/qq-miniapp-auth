/**
 * 二维码取值与渲染。
 *
 * NapCat 返回的二维码可能是：dataURL、裸 base64、http(s) 链接、原始字符串。
 * 前端统一需要 `qrImage`（dataURL），所以这里做一次归一化。
 * 另外提供「读 NapCat 落盘的 qrcode.png」兜底，用于 WebUI 不可用的老版本。
 */
import fs from "node:fs";
import path from "node:path";
import QRCode from "qrcode";
import { config } from "../config.js";

/** 从上游返回里挑出二维码值。 */
export function pickQrValue(result) {
  if (typeof result === "string") return result;
  if (!result || typeof result !== "object") return undefined;
  return (
    result.qrcode ||
    result.qrCode ||
    result.qrUrl ||
    result.qr_url ||
    result.image ||
    result.imageUrl ||
    result.image_url ||
    result.base64
  );
}

/** 把任意二维码值转成前端可显示的 dataURL。 */
export async function makeQrImage(value) {
  if (typeof value !== "string" || !value.trim()) return undefined;
  const qr = value.trim();
  if (/^data:image\//i.test(qr)) return qr;
  if (/^[A-Za-z0-9+/]+={0,2}$/.test(qr) && qr.length > 128) return `data:image/png;base64,${qr}`;
  return QRCode.toDataURL(qr, { margin: 1, width: 280 });
}

/** 可能的 qrcode.png 落盘位置。 */
function qrImageCandidates() {
  const candidates = [];
  const add = (value) => {
    const file = String(value || "").trim();
    if (file && !candidates.includes(file)) candidates.push(file);
  };
  add(config.napcatQrImagePath);
  const workdir = process.env.NAPCAT_WORKDIR;
  add(workdir && path.join(workdir, "cache", "qrcode.png"));
  for (const root of [process.env.APPDATA, process.env.LOCALAPPDATA]) {
    add(root && path.join(root, "NapCat", "cache", "qrcode.png"));
    add(root && path.join(root, "Tencent", "QQ", "NapCat", "cache", "qrcode.png"));
  }
  return candidates;
}

/** 读取落盘的二维码图片，读不到返回 undefined。 */
export function readNapcatQrImage() {
  for (const file of qrImageCandidates()) {
    try {
      const stat = fs.statSync(file);
      if (!stat.isFile() || stat.size < 1 || stat.size > 8 * 1024 * 1024) continue;
      const image = fs.readFileSync(file);
      if (image.length > 0) return `data:image/png;base64,${image.toString("base64")}`;
    } catch {
      // NapCat 可能还没写二维码，继续下一个候选路径。
    }
  }
  return undefined;
}
