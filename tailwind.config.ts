import type { Config } from "tailwindcss";

const config: Config = {
  content: [
    "./src/pages/**/*.{js,ts,jsx,tsx,mdx}",
    "./src/components/**/*.{js,ts,jsx,tsx,mdx}",
    "./src/app/**/*.{js,ts,jsx,tsx,mdx}",
  ],
  theme: {
    extend: {
      // Square corners on panels; buttons and pills keep their own radius.
      borderRadius: { lg: "2px", xl: "0px", "2xl": "0px" },
      fontFamily: { sans: ["var(--font-archivo)", "Arial", "sans-serif"] },
      colors: {
        // Neutrals carry a little petrol so greys sit with the palette in globals.css.
        gray: { 50: "#F6F8F7", 100: "#EDF0EE", 200: "#D3DAD9", 300: "#B9C6C5", 400: "#6F8186", 500: "#51646A", 600: "#3B4E54", 700: "#24383E", 800: "#132A30", 900: "#0B1D21" },
        slate: { 400: "#6F8186", 500: "#51646A", 600: "#3B4E54", 700: "#24383E" },
        // Blue is the link petrol: there is no second brand colour.
        blue: { 50: "#E9F2F3", 100: "#D5E2E2", 200: "#B5CFD2", 300: "#7FAAB0", 400: "#3F7F89", 500: "#0B5563", 600: "#0B5563", 700: "#0B3A42", 800: "#0F3038", 900: "#06191D" },
      },
    },
  },
  plugins: [],
};
export default config;
