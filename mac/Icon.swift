// Draws Central's app icon (a calm horizon in a ring) at every size an
// .iconset needs. Usage: swift Icon.swift <iconset-dir>
import AppKit

let out = CommandLine.arguments[1]
try? FileManager.default.createDirectory(atPath: out, withIntermediateDirectories: true)

func rgb(_ hex: UInt32, _ a: CGFloat = 1) -> CGColor {
  CGColor(srgbRed: CGFloat((hex >> 16) & 0xFF) / 255, green: CGFloat((hex >> 8) & 0xFF) / 255, blue: CGFloat(hex & 0xFF) / 255, alpha: a)
}

func draw(_ px: Int) -> Data {
  let s = CGFloat(px)
  let cs = CGColorSpace(name: CGColorSpace.sRGB)!
  let ctx = CGContext(data: nil, width: px, height: px, bitsPerComponent: 8, bytesPerRow: 0, space: cs, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!

  // macOS icon grid: a rounded square inset ~10%.
  let inset = s * 0.098
  let rect = CGRect(x: inset, y: inset, width: s - inset * 2, height: s - inset * 2)
  let radius = rect.width * 0.225
  let tile = CGPath(roundedRect: rect, cornerWidth: radius, cornerHeight: radius, transform: nil)

  ctx.saveGState()
  ctx.setShadow(offset: CGSize(width: 0, height: -s * 0.012), blur: s * 0.03, color: rgb(0x000000, 0.35))
  ctx.addPath(tile)
  ctx.setFillColor(rgb(0x121A23))
  ctx.fillPath()
  ctx.restoreGState()

  ctx.saveGState()
  ctx.addPath(tile)
  ctx.clip()
  // Night sky: deep slate to indigo.
  let sky = CGGradient(colorsSpace: cs, colors: [rgb(0x232C52), rgb(0x16202B), rgb(0x0F161E)] as CFArray, locations: [0, 0.55, 1])!
  ctx.drawLinearGradient(sky, start: CGPoint(x: 0, y: rect.maxY), end: CGPoint(x: 0, y: rect.minY), options: [])
  // A soft lavender glow behind the ring.
  let glow = CGGradient(colorsSpace: cs, colors: [rgb(0xA69FD8, 0.35), rgb(0xA69FD8, 0)] as CFArray, locations: [0, 1])!
  ctx.drawRadialGradient(glow, startCenter: CGPoint(x: s * 0.5, y: s * 0.56), startRadius: 0, endCenter: CGPoint(x: s * 0.5, y: s * 0.56), endRadius: s * 0.42, options: [])
  // A few stars.
  for (x, y, r) in [(0.28, 0.76, 0.006), (0.70, 0.80, 0.005), (0.78, 0.66, 0.004), (0.22, 0.6, 0.004), (0.6, 0.86, 0.003)] as [(CGFloat, CGFloat, CGFloat)] {
    ctx.setFillColor(rgb(0xFFFFFF, 0.75))
    ctx.fillEllipse(in: CGRect(x: s * x, y: s * y, width: s * r * 2, height: s * r * 2))
  }
  ctx.restoreGState()

  // The ring, with the celadon sea filling its lower part.
  let c = CGPoint(x: s * 0.5, y: s * 0.53)
  let r = s * 0.23
  ctx.saveGState()
  ctx.addEllipse(in: CGRect(x: c.x - r, y: c.y - r, width: r * 2, height: r * 2))
  ctx.clip()
  let sea = CGGradient(colorsSpace: cs, colors: [rgb(0x9CCFC0), rgb(0x5E9C8A)] as CFArray, locations: [0, 1])!
  ctx.clip(to: CGRect(x: c.x - r, y: c.y - r, width: r * 2, height: r * 0.86))
  ctx.drawLinearGradient(sea, start: CGPoint(x: 0, y: c.y - r * 0.14), end: CGPoint(x: 0, y: c.y - r), options: [])
  ctx.restoreGState()

  ctx.setStrokeColor(rgb(0xDCE4EA))
  ctx.setLineWidth(s * 0.032)
  ctx.strokeEllipse(in: CGRect(x: c.x - r, y: c.y - r, width: r * 2, height: r * 2))

  // Waterline reflection.
  ctx.setStrokeColor(rgb(0xDCE4EA, 0.28))
  ctx.setLineWidth(s * 0.012)
  ctx.setLineCap(.round)
  ctx.move(to: CGPoint(x: s * 0.3, y: s * 0.22))
  ctx.addLine(to: CGPoint(x: s * 0.7, y: s * 0.22))
  ctx.strokePath()

  let image = ctx.makeImage()!
  let rep = NSBitmapImageRep(cgImage: image)
  return rep.representation(using: .png, properties: [:])!
}

for (name, px) in [("16x16", 16), ("16x16@2x", 32), ("32x32", 32), ("32x32@2x", 64), ("128x128", 128), ("128x128@2x", 256), ("256x256", 256), ("256x256@2x", 512), ("512x512", 512), ("512x512@2x", 1024)] {
  try! draw(px).write(to: URL(fileURLWithPath: "\(out)/icon_\(name).png"))
}
