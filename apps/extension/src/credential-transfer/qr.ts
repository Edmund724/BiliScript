import qrcode from "qrcode-generator";

const CELL_SIZE = 4;
const QUIET_ZONE = 4;

export function drawTransferQr(canvas: HTMLCanvasElement, text: string): void {
  try {
    const qr = qrcode(0, "M");
    qr.addData(text, "Byte");
    qr.make();
    const modules = qr.getModuleCount() + QUIET_ZONE * 2;
    const size = modules * CELL_SIZE;
    canvas.style.setProperty("--qr-step", modules + "px");
    canvas.width = canvas.height = size;
    const context = canvas.getContext("2d");
    if (context) {
      context.fillStyle = "white";
      context.fillRect(0, 0, size, size);
      context.translate(QUIET_ZONE * CELL_SIZE, QUIET_ZONE * CELL_SIZE);
      qr.renderTo2dContext(context, CELL_SIZE);
      return;
    }
  } catch {
    throw new Error("无法生成迁移二维码，请减少选择后重试。");
  }
  throw new Error("浏览器无法绘制迁移二维码，请允许扩展使用画布后重试。");
}
