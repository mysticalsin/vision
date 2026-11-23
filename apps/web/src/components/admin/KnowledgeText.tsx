/** Document text as a text node. Markup in the source stays characters. */
export function KnowledgeText({ text }: { text: string }) {
  return <p className="whitespace-pre-wrap text-base leading-relaxed text-foreground">{text}</p>;
}
