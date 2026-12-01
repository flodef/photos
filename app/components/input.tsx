import { InputHTMLAttributes, TextareaHTMLAttributes } from "react";

export function Input({
  className = "",
  ...props
}: InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      className={`w-full rounded-xl border border-white/10 bg-surface-3 px-3 py-2 text-sm text-gray-100 outline-none placeholder:text-gray-500 focus:border-primary ${className}`}
      {...props}
    />
  );
}

export function TextArea({
  className = "",
  ...props
}: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return (
    <textarea
      className={`w-full rounded-xl border border-white/10 bg-surface-3 px-3 py-2 text-sm text-gray-100 outline-none placeholder:text-gray-500 focus:border-primary ${className}`}
      {...props}
    />
  );
}
