import qrcode from './vendor/qrcode.cjs';
export function pairingDetails(value) {
  const source = Array.isArray(value) ? (value.find(v => v._main) ?? value[0]) : value;
  if (!source || typeof source !== 'object') return {pincode: null, qrDataUrl: null, isPaired: false};
  const pincode =
    typeof source.pincode === 'string' && /^\d{3}-\d{2}-\d{3}$/.test(source.pincode) ? source.pincode : null;
  let qrDataUrl = null;
  if (typeof source.setupCode === 'string' && /^X-HM:\/\/[A-Z0-9]{13}$/.test(source.setupCode)) {
    const qr = qrcode(0, 'M');
    qr.addData(source.setupCode, 'Byte');
    qr.make();
    const svg = qr.createSvgTag({cellSize: 6, margin: 24, scalable: true});
    qrDataUrl = 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64');
  }
  return {
    displayName: typeof source.displayName === 'string' ? source.displayName : 'Starnest',
    pincode,
    qrDataUrl,
    isPaired: source.isPaired === true,
  };
}
