import { useId, type InputHTMLAttributes } from "react";

export interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  label?: string;
  hint?: string;
  error?: string;
}

export function Input({ label, hint, error, id, className = "", ...props }: InputProps) {
  const generatedId = useId();
  const inputId = id ?? generatedId;

  return (
    <div className="ll-field">
      {label ? (
        <label htmlFor={inputId} className="ll-field-label">
          {label}
        </label>
      ) : null}
      <input
        id={inputId}
        className={`ll-input ${error ? "ll-input--error" : ""} ${className}`.trim()}
        aria-invalid={Boolean(error)}
        {...props}
      />
      {error ? (
        <span className="ll-field-error">{error}</span>
      ) : hint ? (
        <span className="ll-field-hint">{hint}</span>
      ) : null}
    </div>
  );
}
