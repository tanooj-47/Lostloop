export function BrandMark({ size = 34 }: { size?: number }) {
  return (
    <span
      className="ll-brand-mark"
      aria-hidden="true"
      style={{
        width: size,
        height: size,
        background: "transparent",
        padding: 0,
      }}
    >
      <svg width={size} height={size} viewBox="0 0 64 64" fill="none">
        <path
          d="M32 4C18.745 4 8 14.745 8 28c0 15.6 19.6 30.1 22.3 32.02a3 3 0 0 0 3.4 0C36.4 58.1 56 43.6 56 28 56 14.745 45.255 4 32 4Z"
          fill="#C84B31"
        />
        <circle cx="32" cy="27" r="16" fill="#FAF9F6" />
        <path
          d="M20.5 27c0-3.314 2.686-6 6-6 3.1 0 4.8 2.4 5.5 6 .7 3.6 2.4 6 5.5 6 3.314 0 6-2.686 6-6s-2.686-6-6-6c-3.1 0-4.8 2.4-5.5 6-.7 3.6-2.4 6-5.5 6-3.314 0-6-2.686-6-6Z"
          stroke="#0F766E"
          strokeWidth="3.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path d="M32 23.2 35.8 27 32 30.8 28.2 27 32 23.2Z" fill="#C84B31" />
      </svg>
    </span>
  );
}
