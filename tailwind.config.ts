import type { Config } from "tailwindcss";
import tailwindcssAnimate from "tailwindcss-animate";

export default {
  darkMode: ["class"],
  content: ["./pages/**/*.{ts,tsx}", "./components/**/*.{ts,tsx}", "./app/**/*.{ts,tsx}", "./src/**/*.{ts,tsx}"],
  prefix: "",
  theme: {
    container: {
      center: true,
      padding: "2rem",
      screens: {
        "2xl": "1400px",
      },
    },
    extend: {
      fontFamily: {
        sans: ['Inter', 'system-ui', 'sans-serif'],
      },
      colors: {
        border: "hsl(var(--border))",
        input: "hsl(var(--input))",
        ring: "hsl(var(--ring))",
        background: "hsl(var(--background))",
        foreground: "hsl(var(--foreground))",
        primary: {
          DEFAULT: "hsl(var(--primary))",
          foreground: "hsl(var(--primary-foreground))",
        },
        secondary: {
          DEFAULT: "hsl(var(--secondary))",
          foreground: "hsl(var(--secondary-foreground))",
        },
        destructive: {
          DEFAULT: "hsl(var(--destructive))",
          foreground: "hsl(var(--destructive-foreground))",
        },
        muted: {
          DEFAULT: "hsl(var(--muted))",
          foreground: "hsl(var(--muted-foreground))",
        },
        accent: {
          DEFAULT: "hsl(var(--accent))",
          foreground: "hsl(var(--accent-foreground))",
        },
        popover: {
          DEFAULT: "hsl(var(--popover))",
          foreground: "hsl(var(--popover-foreground))",
        },
        card: {
          DEFAULT: "hsl(var(--card))",
          foreground: "hsl(var(--card-foreground))",
        },
        sidebar: {
          DEFAULT: "hsl(var(--sidebar-background))",
          foreground: "hsl(var(--sidebar-foreground))",
          primary: "hsl(var(--sidebar-primary))",
          "primary-foreground": "hsl(var(--sidebar-primary-foreground))",
          accent: "hsl(var(--sidebar-accent))",
          "accent-foreground": "hsl(var(--sidebar-accent-foreground))",
          border: "hsl(var(--sidebar-border))",
          ring: "hsl(var(--sidebar-ring))",
        },
        whatsapp: {
          DEFAULT: "hsl(var(--whatsapp))",
          dark: "hsl(var(--whatsapp-dark))",
          light: "hsl(var(--whatsapp-light))",
          foreground: "hsl(var(--whatsapp-foreground))",
        },
        success: {
          DEFAULT: "hsl(var(--success))",
          foreground: "hsl(var(--success-foreground))",
        },
        warning: {
          DEFAULT: "hsl(var(--warning))",
          foreground: "hsl(var(--warning-foreground))",
        },
        info: {
          DEFAULT: "hsl(var(--info))",
          foreground: "hsl(var(--info-foreground))",
        },
        instagram: {
          DEFAULT: "hsl(var(--instagram))",
          foreground: "hsl(var(--instagram-foreground))",
        },
        surface: {
          1: "hsl(var(--surface-1))",
          2: "hsl(var(--surface-2))",
          3: "hsl(var(--surface-3))",
        },
      },
      borderRadius: {
        lg: "var(--radius)",
        md: "calc(var(--radius) - 2px)",
        sm: "calc(var(--radius) - 4px)",
      },
      // Sombras mais macias, em camadas, no mesmo tom frio dos cinzas
      boxShadow: {
        xs: "0 1px 1px 0 hsl(220 20% 10% / 0.04)",
        sm: "0 1px 2px 0 hsl(220 20% 10% / 0.06)",
        DEFAULT: "0 1px 3px 0 hsl(220 20% 10% / 0.07), 0 1px 2px -1px hsl(220 20% 10% / 0.05)",
        md: "0 4px 8px -2px hsl(220 20% 10% / 0.08), 0 2px 4px -2px hsl(220 20% 10% / 0.05)",
        lg: "0 12px 24px -6px hsl(220 20% 10% / 0.11), 0 4px 8px -4px hsl(220 20% 10% / 0.06)",
        xl: "0 20px 40px -12px hsl(220 20% 10% / 0.16), 0 8px 16px -8px hsl(220 20% 10% / 0.08)",
        "2xl": "0 32px 64px -16px hsl(220 20% 10% / 0.24)",
      },
      // Movimento (mesmos valores das variáveis --dur-* e --ease-* do index.css)
      transitionDuration: {
        instant: "90ms",
        fast: "160ms",
        base: "240ms",
        slow: "380ms",
      },
      transitionTimingFunction: {
        DEFAULT: "cubic-bezier(0.2, 0, 0, 1)",
        standard: "cubic-bezier(0.2, 0, 0, 1)",
        exit: "cubic-bezier(0.3, 0, 1, 1)",
        spring: "cubic-bezier(0.34, 1.4, 0.64, 1)",
      },
      keyframes: {
        "accordion-down": {
          from: { height: "0", opacity: "0" },
          to: { height: "var(--radix-accordion-content-height)", opacity: "1" },
        },
        "accordion-up": {
          from: { height: "var(--radix-accordion-content-height)", opacity: "1" },
          to: { height: "0", opacity: "0" },
        },
        "fade-in": {
          "0%": { opacity: "0", transform: "translateY(6px)" },
          "100%": { opacity: "1", transform: "translateY(0)" },
        },
        "fade-out": {
          "0%": { opacity: "1", transform: "translateY(0)" },
          "100%": { opacity: "0", transform: "translateY(6px)" },
        },
        "scale-in": {
          "0%": { transform: "scale(0.97)", opacity: "0" },
          "100%": { transform: "scale(1)", opacity: "1" },
        },
        "slide-in-right": {
          "0%": { transform: "translateX(100%)" },
          "100%": { transform: "translateX(0)" },
        },
        "slide-out-right": {
          "0%": { transform: "translateX(0)" },
          "100%": { transform: "translateX(100%)" },
        },
        shimmer: {
          "100%": { transform: "translateX(100%)" },
        },
      },
      animation: {
        "accordion-down": "accordion-down 0.24s cubic-bezier(0.2, 0, 0, 1)",
        "accordion-up": "accordion-up 0.2s cubic-bezier(0.3, 0, 1, 1)",
        "fade-in": "fade-in 0.24s cubic-bezier(0.2, 0, 0, 1) forwards",
        "fade-out": "fade-out 0.2s cubic-bezier(0.3, 0, 1, 1) forwards",
        "scale-in": "scale-in 0.2s cubic-bezier(0.2, 0, 0, 1) forwards",
        "slide-in-right": "slide-in-right 0.28s cubic-bezier(0.2, 0, 0, 1)",
        "slide-out-right": "slide-out-right 0.2s cubic-bezier(0.3, 0, 1, 1)",
        enter: "fade-in 0.24s cubic-bezier(0.2, 0, 0, 1), scale-in 0.2s cubic-bezier(0.2, 0, 0, 1)",
        exit: "fade-out 0.2s cubic-bezier(0.3, 0, 1, 1)",
        shimmer: "shimmer 2s infinite",
      },
    },
  },
  plugins: [tailwindcssAnimate],
} satisfies Config;
