const sections = [
  {
    title: "Avant d’expédier",
    tips: [
      "Appelez ou écrivez sur WhatsApp à chaque acheteur pour confirmer sa commande avant de l’expédier.",
      "Vérifiez l’adresse avec un repère facile à reconnaître, comme une boutique, une école ou un rond-point.",
      "Pour un article coûteux, demandez un petit acompte avant l’envoi afin de confirmer l’engagement de l’acheteur.",
      "Envoyez une photo de l’article emballé pour que l’acheteur sache ce qui a été préparé.",
    ],
  },
  {
    title: "Pendant la livraison",
    tips: [
      "Prévenez l’acheteur à l’avance du jour prévu pour la livraison.",
      "Partagez le contact du coursier pour faciliter la coordination au moment de la remise.",
      "Évitez de programmer la livraison aux heures où l’acheteur vous a dit être absent.",
    ],
  },
  {
    title: "Après la livraison",
    tips: [
      "Recontactez l’acheteur dans les 24 heures suivant un refus pour comprendre la raison et convenir de la suite.",
      "Tenez une liste simple des acheteurs ayant déjà refusé un colis pour confirmer soigneusement les prochaines commandes.",
      "Notez chaque mois vos colis expédiés et refusés afin de suivre votre taux de refus.",
    ],
  },
];

const closing =
  "Dropi prépare un service de ramassage à domicile sur créneau horaire dans le Grand Tunis. Rejoignez la liste d'attente pour en profiter en premier.";

const winAnsiOverrides: Record<string, number> = {
  "’": 0x92,
  "‘": 0x91,
  "“": 0x93,
  "”": 0x94,
  "–": 0x96,
  "—": 0x97,
  "…": 0x85,
  œ: 0x9c,
  Œ: 0x8c,
};

function toWinAnsiHex(text: string): string {
  return [...text]
    .map((character) => {
      const codePoint = character.codePointAt(0) ?? 0x3f;
      const value =
        winAnsiOverrides[character] ??
        (codePoint <= 0x7f || (codePoint >= 0xa0 && codePoint <= 0xff)
          ? codePoint
          : 0x3f);
      return value.toString(16).padStart(2, "0");
    })
    .join("")
    .toUpperCase();
}

function wrapText(text: string, maxCharacters: number): string[] {
  const words = text.split(/\s+/);
  const lines: string[] = [];
  let line = "";

  for (const word of words) {
    const candidate = line ? `${line} ${word}` : word;
    if (candidate.length > maxCharacters && line) {
      lines.push(line);
      line = word;
    } else {
      line = candidate;
    }
  }

  if (line) lines.push(line);
  return lines;
}

function createContentStream(): Buffer {
  const commands: string[] = [
    "q",
    "0.09 0.33 0.29 rg",
    "0 756 595 86 re",
    "f",
    "Q",
    `0.97 0.96 0.92 rg BT /F2 20 Tf 48 806 Td <${toWinAnsiHex("Le guide anti-retours")}> Tj ET`,
    `0.97 0.96 0.92 rg BT /F1 12 Tf 48 782 Td <${toWinAnsiHex("10 astuces pour réduire les colis refusés")}> Tj ET`,
  ];

  let y = 729;
  let number = 1;
  const bodyColor = "0.09 0.23 0.21";
  const headingColor = "0.09 0.33 0.29";

  for (const section of sections) {
    commands.push(
      `${headingColor} rg BT /F2 12 Tf 48 ${y} Td <${toWinAnsiHex(section.title.toUpperCase())}> Tj ET`,
    );
    y -= 19;

    for (const tip of section.tips) {
      const lines = wrapText(`${number}. ${tip}`, 86);
      for (const [index, line] of lines.entries()) {
        const x = index === 0 ? 50 : 63;
        commands.push(
          `${bodyColor} rg BT /F1 9.5 Tf 1 0 0 1 ${x} ${y} Tm <${toWinAnsiHex(line)}> Tj ET`,
        );
        y -= 13;
      }
      y -= 4;
      number += 1;
    }

    y -= 5;
  }

  const closingLines = wrapText(closing, 86);
  const closingBoxHeight = closingLines.length * 14 + 26;
  const closingBoxY = y - closingBoxHeight + 2;
  commands.push(
    "q",
    "0.85 0.92 0.48 rg",
    `48 ${closingBoxY} 499 ${closingBoxHeight} re`,
    "f",
    "Q",
  );
  closingLines.forEach((line, index) => {
    commands.push(
      `0.09 0.23 0.21 rg BT /F1 9.5 Tf 1 0 0 1 60 ${closingBoxY + closingBoxHeight - 19 - index * 14} Tm <${toWinAnsiHex(line)}> Tj ET`,
    );
  });

  return Buffer.from(commands.join("\n"), "ascii");
}

export function buildSellerGuidePdf(): Buffer {
  const content = createContentStream();
  const objects = [
    Buffer.from("1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n", "ascii"),
    Buffer.from("2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n", "ascii"),
    Buffer.from(
      "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >>\nendobj\n",
      "ascii",
    ),
    Buffer.from(
      "4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>\nendobj\n",
      "ascii",
    ),
    Buffer.from(
      "5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>\nendobj\n",
      "ascii",
    ),
    Buffer.concat([
      Buffer.from(`6 0 obj\n<< /Length ${content.length} >>\nstream\n`, "ascii"),
      content,
      Buffer.from("\nendstream\nendobj\n", "ascii"),
    ]),
  ];

  const chunks: Buffer[] = [Buffer.from("%PDF-1.4\n", "ascii")];
  const offsets = [0];
  let offset = chunks[0].length;

  for (const object of objects) {
    offsets.push(offset);
    chunks.push(object);
    offset += object.length;
  }

  const crossReferenceOffset = offset;
  const crossReference = [
    `xref\n0 ${objects.length + 1}`,
    "0000000000 65535 f ",
    ...offsets.slice(1).map((itemOffset) => `${String(itemOffset).padStart(10, "0")} 00000 n `),
  ].join("\n");
  const trailer = `\ntrailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${crossReferenceOffset}\n%%EOF\n`;

  chunks.push(Buffer.from(`${crossReference}\n${trailer}`, "ascii"));
  return Buffer.concat(chunks);
}
