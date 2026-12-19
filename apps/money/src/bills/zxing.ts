import { prepareZXingModule, readBarcodes, writeBarcode } from "zxing-wasm/full";
import zxingWasmUrl from "zxing-wasm/full/zxing_full.wasm?url";

/**
 * zxing (WebAssembly) for reading and drawing PDF417 barcodes. The .wasm is served by the app:
 * zxing-wasm would otherwise fetch it from jsDelivr.
 */
prepareZXingModule({
  overrides: {
    locateFile: (path: string, prefix: string) => (path.endsWith(".wasm") ? zxingWasmUrl : prefix + path),
  },
});

export { readBarcodes, writeBarcode };
