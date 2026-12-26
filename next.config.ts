import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  images: { unoptimized: true },
  turbopack: { root: __dirname },
  // bundle the onnx models (~31MB) into the OCR function — serverless
  // filesystems are read-only, so runtime model download is not an option
  outputFileTracingIncludes: {
    "/api/media/[id]/ocr": ["./ocr-models/**/*"],
  },
};

export default nextConfig;
