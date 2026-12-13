import type { Config } from "tailwindcss";

export default {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        ink: {
          950: "#04060a",
          900: "#070a10",
          850: "#0a0e16",
          800: "#0d121b",
          750: "#111722",
          700: "#151d29",
          600: "#1d2735",
          500: "#2a3647",
        },
        mint: {
          50: "#eef6f1",
          100: "#d3ecdf",
          200: "#a5d3bf",
          300: "#74bda2",
          400: "#4da889",
          500: "#358a6f",
          600: "#2a7059",
          700: "#235a48",
          800: "#1d483c",
          900: "#173a30",
        },
        aura: {
          300: "#b3a6e8",
          400: "#9787d8",
          500: "#7c6cc4",
          600: "#6656ab",
        },
        sky2: {
          300: "#93c6dd",
          400: "#65a9c7",
          500: "#4b8fb0",
        },
      },
      fontFamily: {
        sans: [
          "Inter",
          "Segoe UI Variable Text",
          "Segoe UI",
          "system-ui",
          "sans-serif",
        ],
        display: [
          "Segoe UI Variable Display",
          "Inter",
          "Segoe UI",
          "system-ui",
          "sans-serif",
        ],
        mono: ["Cascadia Code", "JetBrains Mono", "Consolas", "monospace"],
      },
      borderRadius: {
        "3xl": "1.75rem",
        "4xl": "2.25rem",
      },
      boxShadow: {
        glass:
          "0 24px 80px -24px rgba(0,0,0,.8), inset 0 1px 0 rgba(255,255,255,.08), inset 0 0 0 1px rgba(255,255,255,.04)",
        glow: "0 0 40px -8px rgba(120,229,185,.45)",
        card: "0 30px 80px -40px rgba(0,0,0,.95)",
        "inner-hairline": "inset 0 0 0 1px rgba(255,255,255,.06)",
      },
      transitionTimingFunction: {
        spring: "cubic-bezier(.22,1.36,.36,1)",
      },
      animation: {
        shimmer: "shimmer 2.2s linear infinite",
        float: "float 9s ease-in-out infinite",
        "pulse-soft": "pulseSoft 3.2s ease-in-out infinite",
        "spin-slow": "spin 6s linear infinite",
        aurora: "aurora 18s ease-in-out infinite alternate",
      },
      keyframes: {
        shimmer: {
          "0%": { backgroundPosition: "-700px 0" },
          "100%": { backgroundPosition: "700px 0" },
        },
        float: {
          "0%,100%": { transform: "translate3d(0,0,0)" },
          "50%": { transform: "translate3d(0,-14px,0)" },
        },
        pulseSoft: {
          "0%,100%": { opacity: ".55" },
          "50%": { opacity: "1" },
        },
        aurora: {
          "0%": { transform: "translate(-4%, -2%) scale(1)" },
          "50%": { transform: "translate(3%, 4%) scale(1.08)" },
          "100%": { transform: "translate(-2%, 2%) scale(1.02)" },
        },
      },
      backgroundImage: {
        "glass-sheen":
          "linear-gradient(135deg, rgba(255,255,255,.10) 0%, rgba(255,255,255,.02) 38%, rgba(255,255,255,0) 60%)",
      },
    },
  },
  plugins: [],
} satisfies Config;
