import qrcode from "qrcode-generator";

// The squares of a QR code for some text, as rows of on and off.
export function qrModules(text) {
  const code = qrcode(0, "M");
  code.addData(text);
  code.make();
  const size = code.getModuleCount();
  return Array.from({ length: size }, (_, row) => Array.from({ length: size }, (_, column) => code.isDark(row, column)));
}

// One path for every dark square, so the code is a single crisp shape at any
// size rather than a few hundred rectangles with seams between them.
export function qrPath(modules) {
  let path = "";
  modules.forEach((row, y) => {
    row.forEach((dark, x) => {
      if (dark) path += `M${x} ${y}h1v1h-1z`;
    });
  });
  return path;
}
