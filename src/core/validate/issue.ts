export interface Issue {
  severity: "error" | "warning" | "info";
  code: string;
  message: string;
}
