import type { PluginClientContext } from "@getpaseo/plugin/client";

export default function contribute(client: PluginClientContext) {
  client.addTheme({
    id: "paseo-dracula",
    name: "Dracula",
    appearance: "dark",
    colors: {
      background: "#282A36",
      foreground: "#F8F8F2",
      raised: "#343746",
      control: "#44475A",
      border: "#4B4D58",
      accent: "#BD93F9",
      mutedForeground: "#BCC2D3",
      ring: "#7482AD",
    },
  });

  client.addTheme({
    id: "paseo-alucard",
    name: "Alucard",
    appearance: "light",
    colors: {
      background: "#FFFBEB",
      foreground: "#1F1F1F",
      raised: "#EFEDDC",
      control: "#CFCFDE",
      border: "#D8D5CC",
      accent: "#644AC9",
      mutedForeground: "#55513E",
      ring: "#6C664B",
    },
  });

  return () => {};
}
