// The engine writes its short reasons in French. The page shows them in
// English; a text it does not know is shown unchanged.

const RULES: Array<[RegExp, string]> = [
  [/^(\d+) % des utilisateurs vers \d+ bande\(s\) du secteur$/, "Move $1% of the users to the other bands of this sector"],
  [/^décalage de (\d+) dB : environ (\d+) % des utilisateurs$/, "Offset of $1 dB to the neighbors: about $2% of the users leave"],
  [/^-(\d+)° de tilt sur (\S+)$/, "Tilt $2 up by $1°"],
  [/^TA p90 (\d+) m pour un site voisin à (\d+) m : ([+-]\d+)° de tilt$/, "Users up to $1 m away (TA p90) while the nearest site is at $2 m: $3° of tilt"],
  [/^TA p90 (\d+) m pour un site voisin à (\d+) m : ([+-]\d+) dB de puissance$/, "Users up to $1 m away (TA p90) while the nearest site is at $2 m: $3 dB of power"],
  [/^nouveau secteur à (\d+)°$/, "new sector at $1°"],
  [/^nouveau site à (\d+) m devant la cellule$/, "new site $1 m in front of the cell"],
  [/^nouvelle porteuse (\S+) \((\d+) MHz\) sur le secteur$/, "new carrier $1 ($2 MHz) on the sector"],
  [/^(\d+) % des utilisateurs quittent la cellule$/, "$1% of the users leave the cell"],
  [/^répartis entre les autres bandes selon leurs utilisateurs actifs$/, "shared between the other bands in proportion to their active users"],
  [/^KPI synthétiques, moyenne de (\d+) jours à l.heure de pointe$/, "Synthetic KPIs, average of the busy hour over $1 days"],
  [/^KPI du réseau importé, moyenne de (\d+) jours à l.heure de pointe$/, "KPIs of the imported network, average of the busy hour over $1 days"],
  [/^décalage d.environ ([\d.]+) dB vers les voisines$/, "offset of about $1 dB to the neighbors"],
  [/^downtilt de ([\d.]+)°$/, "downtilt of $1°"],
  [/^uptilt de ([\d.]+)° de (\S+)$/, "uptilt of $1° on $2"],
  [/^puissance ([+-][\d.]+) dB$/, "power $1 dB"],
  [/^(\S+) passerait au-dessus de (\d+) % de PRB\.$/, "$1 would go above $2% load."],
  [/^Avec (\d+) dB de décalage, le modèle radio ne déplace qu.environ (\d+) % des utilisateurs\.$/, "With $1 dB of offset, the radio model moves only about $2% of the users."],
  [/^aucune bande 4G à ajouter\.$/, "no 4G band to add."],
  [/^Ajout de bande : 4G uniquement\.$/, "Adding a band applies to 4G only."],
  [/^Toutes les bandes 4G sont déjà sur le site\.$/, "The site already has every 4G band."],
  [/^Le site a déjà le nombre maximal de secteurs\.$/, "The site already has the maximum number of sectors."],
  [/^Aucune cellule d.appui disponible\.$/, "No helper cell is available."],
  [/^Caractère non valide\.$/, "Invalid character."],
  [/^indiquez la part des utilisateurs à déplacer\.$/, "enter the share of users to move."],
  [/^indiquez un downtilt de plus de 0°\.$/, "enter a downtilt above 0°."],
  [/^la charge de cette cellule est trop faible\.$/, "the load of this cell is too low."],
  [/^(\d+) bande\(s\) du secteur déjà au-dessus de (\d+) % de PRB : peu de place pour ces utilisateurs, effet non prédit\.$/, "$1 other band(s) of this sector already above $2% load: little room for these users, effect not predicted."],
  [/^(\d+) bande\(s\) du secteur : effet trop faible pour être prédit\.$/, "$1 other band(s) of this sector: effect too small to predict."],
  [/^le modèle ne trouve pas d.effet net dans le sens attendu pour cette cellule\.$/, "the model finds no clear effect in the expected direction for this cell."],
  [/^les autres bandes recevraient trop d.utilisateurs\.$/, "the other bands would receive too many users."],
  [/^indiquez un uptilt de plus de 0°\.$/, "enter an uptilt above 0°."],
  [/^indiquez un changement de puissance\.$/, "enter a power change."],
  [/^la puissance peut monter de ([\d.]+) dB au plus\.$/, "the power can rise by $1 dB at most."],
  [/^aucune cellule en face\.$/, "no facing cell."],
  [/^aucun emplacement à (\d+) m ou plus des sites existants\.$/, "there is no place in front of the cell $1 m or more from the existing sites."],
  [/^trop peu de sites voisins sur cette bande\.$/, "too few neighbor sites on this band."],
  [/^la cellule en face n.utilise pas la même bande\.$/, "the facing cell is on another band."],
  [/^le modèle radio ne donne presque aucune zone à cette cellule\.$/, "the radio model gives this cell almost no area."],
  [/^Plus de puissance attire des utilisateurs : la charge de cette cellule monte\. Pour la soulager, baissez la puissance\.$/, "More power attracts users, so the load of this cell rises. To relieve it, lower the power."],
  [/^En 5G, le modèle radio suppose un faisceau fixe\.$/, "In 5G, the radio model assumes one fixed beam."],
  [/^Une autre bande du secteur est, ou passerait, au-dessus de (\d+) % de PRB : l.équilibrage seul ne suffit pas pour ce secteur\.$/, "Another band of this sector is above $1% load, or would go above it: balancing alone is not enough for this sector."],
  [/^aucune autre bande du secteur n.a les KPI nécessaires\.$/, "no other band of this sector has the KPIs needed."],
  [/^cette cellule n.a pas les KPI nécessaires\.$/, "this cell lacks the KPIs needed."],
  [/^la part acceptée ici va de (\d+) à (\d+) % des utilisateurs\.$/, "the share accepted here is $1% to $2% of the users."],
  [/^(\d+) bande\(s\) du secteur sans KPI : aucun utilisateur ne leur est attribué\.$/, "$1 other band(s) of this sector without KPIs: no users are given to them."],
  [/^Aucune mesure pour ce jour\.$/, "No measurement for this day."],
  [/^Cellule inconnue\.$/, "Unknown cell."],
  [/^Action inconnue\.$/, "Unknown action."],
];

const PREFIXES: Array<[RegExp, string]> = [
  [/^Action non applicable : /, "Action not applicable: "],
  [/^Pas de prédiction : /, "No prediction: "],
  [/^aucune autre action ne suffit : /, "No other action is enough: "],
];

/** "1 other band(s)" -> "1 other band", "2 other band(s)" -> "2 other bands". */
const withPlural = (text: string) => text.replace(/^(\d+)( [a-z]+ (?:band|neighbor))\(s\)/, (_, count: string, noun: string) => `${count}${noun}${count === "1" ? "" : "s"}`);

/** The synthetic network names its sites in French. */
export const siteNameInEnglish = (name: string) => name.replace(/^Site synthétique /, "Synthetic site ");

export function toEnglish(text: string | null | undefined): string {
  if (!text) return "";
  for (const [prefix, english] of PREFIXES) {
    if (prefix.test(text)) return english + toEnglish(text.replace(prefix, ""));
  }
  for (const [rule, english] of RULES) {
    if (rule.test(text)) return withPlural(text.replace(rule, english));
  }
  // Two actions together.
  if (text.includes(" ; ")) return text.split(" ; ").map(toEnglish).join("; ");
  return text;
}
