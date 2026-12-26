// On-demand OCR with rapidocr-node (PP-OCRv6, CPU-only onnxruntime).
// The engine is a lazy process-wide singleton: model loading is one-off,
// inference is ~2-7s per image. Models are bundled in /ocr-models so
// serverless cold starts never hit the network.
import path from "path";

type RecognizeResult = {
  txts: string[];
  scores: number[];
};

type OcrInstance = {
  recognize: (input: Buffer | string) => Promise<RecognizeResult>;
};

let instancePromise: Promise<OcrInstance> | null = null;

async function create(): Promise<OcrInstance> {
  const { RapidOCR } = await import("rapidocr-node");
  const ocr = await RapidOCR.create({
    logLevel: "error",
    modelDirectory: path.join(process.cwd(), "ocr-models"),
    executionProviders: ["cpu"],
  } as never);
  return ocr as unknown as OcrInstance;
}

export function getOcr(): Promise<OcrInstance> {
  if (!instancePromise) instancePromise = create();
  return instancePromise;
}

// Lines come back roughly in reading order already; join with newlines and
// drop empty entries. Keep everything — even imperfect handwritten text is
// useful for search.
export function toText(result: RecognizeResult): string {
  return result.txts.map((t) => t.trim()).filter(Boolean).join("\n");
}
