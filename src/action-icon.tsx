const paths = {
  close: "m6 6 12 12M18 6 6 18",
  check: "m5 12 4 4L19 6",
  more: "M12 5h.01M12 12h.01M12 19h.01",
  refresh: "M20 7v5h-5M20 12a8 8 0 1 0-2.4 5.7",
  external: "M13 5h6v6m0-6-9 9m7-1v6H5V7h6",
  resume: "M13 3H6v18h12v-8M13 3l5 5h-5V3m-4 9h3m-3 4h4m3-2 5-5 2 2-5 5-3 1z",
  cover: "M3 6h18v12H3z m0 1 9 6 9-6",
  download: "M12 3v12m-4-4 4 4 4-4M5 16v4h14v-4",
  send: "m3 11 18-8-8 18-2-8zm8 2L21 3",
} as const;

export function ActionIcon({ name }: { name: keyof typeof paths }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width="20"
      height="20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.65"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={paths[name]} />
    </svg>
  );
}
