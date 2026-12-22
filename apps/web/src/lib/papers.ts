export type Shelf = "people" | "health" | "pets" | "home" | "money" | "contacts" | "loose";
export interface Paper { id: string; shelf: Shelf; name: string; bytes: number; updated_at: string }

export const SHELVES: Array<{ id: Shelf; name: string; note: string }> = [
  { id: "people", name: "People", note: "Passports, birth certificates, school records" },
  { id: "health", name: "Health", note: "Prescriptions, allergies, insurance cards" },
  { id: "pets", name: "Pets", note: "Vaccinations, vet records, microchip numbers" },
  { id: "home", name: "Home and car", note: "Insurance, deeds, titles, manuals" },
  { id: "money", name: "Money", note: "Accounts, wills, tax returns" },
  { id: "contacts", name: "Contacts", note: "Who to call, and where to meet" },
];

export const paperUrl = (id: string) => `/api/papers/file?id=${encodeURIComponent(id)}`;

/** The paper as a file, ready to attach to a question. */
export async function fetchPaper(id: string): Promise<File> {
  const response = await fetch(paperUrl(id));
  if (!response.ok) throw new Error(((await response.json().catch(() => ({}))) as { error?: string }).error ?? "That paper couldn’t be opened.");
  const name = id.slice(id.indexOf("/") + 1);
  return new File([await response.blob()], name, { type: response.headers.get("content-type")?.split(";")[0] ?? "" });
}
