import nextConfig from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

export default [
  { ignores: [".next/**", "node_modules/**", "drizzle/**"] },
  ...nextConfig,
  ...nextTs,
];
