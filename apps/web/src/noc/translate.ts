// The first rules are for the current engine; networks loaded by an older one keep its reasons.
// The engine writes its short reasons in French. The console shows them in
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
  [/^aucune action simulable ici$/, "No action can be simulated here"],
  [/^décalage d.environ ([\d.]+) dB vers les voisines$/, "offset of about $1 dB to the neighbors"],
  [/^downtilt de ([\d.]+)°$/, "downtilt of $1°"],
  [/^uptilt de ([\d.]+)° de (\S+)$/, "uptilt of $1° on $2"],
  [/^puissance ([+-][\d.]+) dB$/, "power $1 dB"],
  [/^(\S+) passerait au-dessus de (\d+) % de PRB\.$/, "$1 would go above $2% load."],
  [/^Avec (\d+) dB de décalage, le modèle radio ne déplace qu.environ (\d+) % des utilisateurs\.$/, "With $1 dB of offset, the radio model moves only about $2% of the users."],
  [/^aucune bande 4G à ajouter\.$/, "no 4G band to add."],
  [/^(\d+) bande\(s\) sœur\(s\) sous (\d+) % PRB$/, "$1 other band(s) of this sector below $2% PRB load"],
  [/^(\d+) voisine\(s\) en recouvrement sous (\d+) % PRB$/, "$1 overlapping neighbor(s) below $2% PRB load"],
  [/^cellule en vis-à-vis inclinée ≥ (\d+)° et peu chargée$/, "Facing cell tilted ≥ $1° and lightly loaded"],
  [/^TA p90 (\d+) m pour un site voisin à (\d+) m, tilt ([\d.-]+)°$/, "Users up to $1 m away (TA p90) while the nearest site is at $2 m; tilt $3°"],
  [/^TA p90 (\d+) m pour un site voisin à (\d+) m, puissance ([\d.]+) dBm à baisser$/, "Users up to $1 m away (TA p90) while the nearest site is at $2 m; power of $3 dBm to lower"],
  [/^puissance ([\d.]+) dBm sur ([\d.]+) max$/, "Power at $1 dBm, maximum $2 dBm"],
  [/^bande absente : (.+)$/, "Band missing on the site: $1"],
  [/^(\d+) secteurs sur le site$/, "$1 sectors on the site"],
  [/^bandes et secteurs déjà au maximum$/, "Bands and sectors already at their maximum"],
  [/^Ajout de bande : 4G uniquement\.$/, "Adding a band applies to 4G only."],
  [/^Toutes les bandes 4G sont déjà sur le site\.$/, "The site already has every 4G band."],
  [/^Le site a déjà le nombre maximal de secteurs\.$/, "The site already has the maximum number of sectors."],
  [/^Aucune cellule d.appui disponible\.$/, "No helper cell is available."],
  [/^prédiction disponible pour la 4G uniquement\.$/, "prediction available for 4G only."],
  [/^cette cellule n.a pas les KPI mensuels nécessaires, ou sa charge est trop faible\.$/, "this cell lacks the monthly KPIs needed, or its load is too low."],
  [/^aucun cas réel d.ajout de cette bande pour apprendre\.$/, "no real case of adding this band to learn from."],
  [/^le nouveau site serait à plus de 1,5 km, où le gain n.est pas prouvé\.$/, "the new site would be more than 1.5 km away, where the gain is not proven."],
  [/^la cellule n.est pas parmi les plus proches du site\.$/, "the cell is not among the closest to the new site."],
  [/^le modèle CAPEX n.est pas installé sur ce serveur\.$/, "the CAPEX model is not installed on this server."],
  [/^Aucune mesure pour cette cellule\.$/, "No measurement for this cell."],
  [/^Caractère non valide\.$/, "Invalid character."],
  [/^cette cellule n.a pas les KPI mensuels nécessaires\.$/, "this cell lacks the monthly KPIs needed."],
  [/^indiquez la part des utilisateurs à déplacer\.$/, "enter the share of users to move."],
  [/^indiquez un downtilt de plus de 0°\.$/, "enter a downtilt above 0°."],
  [/^la charge de cette cellule est trop faible\.$/, "the load of this cell is too low."],
  [/^cette action n.a été testée que pour (\d+) à (\d+) % des utilisateurs\.$/, "this action was only tested with $1% to $2% of the users leaving."],
  [/^Au-dessus de (\d+) % de PRB, l.erreur est plus grande\.$/, "Above $1% load, the error is larger."],
  [/^(\d+) bande\(s\) du secteur déjà au-dessus de (\d+) % de PRB : peu de place pour ces utilisateurs, effet non prédit\.$/, "$1 other band(s) of this sector already above $2% load: little room for these users, effect not predicted."],
  [/^(\d+) bande\(s\) du secteur sans prédiction : aucun cas réel comparable\.$/, "$1 other band(s) of this sector not predicted: no comparable real case."],
  [/^(\d+) bande\(s\) du secteur avec trop peu d.utilisateurs en plus : effet trop faible pour être prédit\.$/, "$1 other band(s) of this sector with too few extra users: effect too small to predict."],
  [/^(\d+) bande\(s\) du secteur : effet trop faible pour être prédit\.$/, "$1 other band(s) of this sector: effect too small to predict."],
  [/^les autres bandes recevraient trop d.utilisateurs, aucun cas réel comparable\.$/, "the other bands would receive too many users, with no comparable real case."],
  [/^le modèle ne trouve pas d.effet net dans le sens attendu pour cette cellule\.$/, "the model finds no clear effect in the expected direction for this cell."],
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
  [/^aucun cas réel comparable à cette cellule 5G\.$/, "no real case comparable to this 5G cell."],
  [/^Au-dessus de (\d+) % de PRB, le test n.a porté que sur (\d+) cellules 5G\.$/, "Above $1% load, the test had only $2 5G cells."],
  [/^Une autre bande du secteur est, ou passerait, au-dessus de (\d+) % de PRB : l.équilibrage seul ne suffit pas pour ce secteur\.$/, "Another band of this sector is above $1% load, or would go above it: balancing alone is not enough for this sector."],
  [/^aucune autre bande du secteur n.a les KPI nécessaires\.$/, "no other band of this sector has the KPIs needed."],
  [/^cette cellule n.a pas les KPI nécessaires\.$/, "this cell lacks the KPIs needed."],
  [/^le modèle OPEX entraîné n.est pas installé sur ce serveur\.$/, "the trained OPEX model is not installed on this server."],
  [/^le modèle (OPEX|CAPEX) de ce serveur est incomplet ou endommagé\.$/, "the $1 model on this server is incomplete or damaged."],
  [/^la part acceptée ici va de (\d+) à (\d+) % des utilisateurs\.$/, "the share accepted here is $1% to $2% of the users."],
  [/^L.erreur a été mesurée sur les 4 heures les plus chargées, pas sur une heure de pointe par jour comme ici\.$/, "The error was measured on the 4 busiest hours, not on one busy hour a day as here."],
  [/^(\d+) bande\(s\) du secteur sans KPI : aucun utilisateur ne leur est attribué\.$/, "$1 other band(s) of this sector without KPIs: no users are given to them."],
  [/^Aucune mesure pour ce jour\.$/, "No measurement for this day."],
  [/^Cellule inconnue\.$/, "Unknown cell."],
  [/^Action inconnue\.$/, "Unknown action."],
  [/^Aucun jeu de données NetVision V3 n.est chargé\.$/, "No NetVision dataset is loaded."],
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
