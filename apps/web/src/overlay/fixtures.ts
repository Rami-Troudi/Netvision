export interface GeoJSONFeature<G = unknown, P = Record<string, unknown>> {
  type: "Feature";
  id?: string | number;
  properties: P;
  geometry: G;
}

export interface GeoJSONPolygon {
  type: "Polygon";
  coordinates: number[][][];
}

export interface GeoJSONFeatureCollection<G = unknown, P = Record<string, unknown>> {
  type: "FeatureCollection";
  features: GeoJSONFeature<G, P>[];
}

export interface TechnicalPoint {
  id: string;
  name: string;
  coordinates: [number, number]; // [lon, lat]
  nodeClass: "Class A" | "Class B" | "Class C";
  category: "Benchmark Node" | "Regional Node" | "Local Node";
  elevationM: number;
  synthetic: true;
  color: [number, number, number, number]; // RGBA 0-255
}

export const TECHNICAL_POINT_FIXTURE: readonly TechnicalPoint[] = [
  // Greater Tunis & Northeast
  { id: "FIX-PT-001", name: "Technical Fixture Point 01 (Tunis Central)", coordinates: [10.1815, 36.8005], nodeClass: "Class A", category: "Benchmark Node", elevationM: 15, synthetic: true, color: [37, 99, 235, 230] },
  { id: "FIX-PT-002", name: "Technical Fixture Point 02 (Tunis North)", coordinates: [10.1705, 36.8210], nodeClass: "Class A", category: "Benchmark Node", elevationM: 35, synthetic: true, color: [37, 99, 235, 230] },
  { id: "FIX-PT-003", name: "Technical Fixture Point 03 (Tunis East)", coordinates: [10.2340, 36.8320], nodeClass: "Class A", category: "Benchmark Node", elevationM: 5, synthetic: true, color: [37, 99, 235, 230] },
  { id: "FIX-PT-004", name: "Technical Fixture Point 04 (Lac East)", coordinates: [10.2650, 36.8450], nodeClass: "Class B", category: "Regional Node", elevationM: 4, synthetic: true, color: [14, 165, 233, 230] },
  { id: "FIX-PT-005", name: "Technical Fixture Point 05 (La Marsa)", coordinates: [10.3250, 36.8780], nodeClass: "Class B", category: "Regional Node", elevationM: 18, synthetic: true, color: [14, 165, 233, 230] },
  { id: "FIX-PT-006", name: "Technical Fixture Point 06 (Carthage)", coordinates: [10.3220, 36.8525], nodeClass: "Class C", category: "Local Node", elevationM: 42, synthetic: true, color: [100, 116, 139, 230] },
  { id: "FIX-PT-007", name: "Technical Fixture Point 07 (Sidi Bou Said)", coordinates: [10.3420, 36.8710], nodeClass: "Class C", category: "Local Node", elevationM: 85, synthetic: true, color: [100, 116, 139, 230] },
  { id: "FIX-PT-008", name: "Technical Fixture Point 08 (Ariana)", coordinates: [10.1950, 36.8620], nodeClass: "Class A", category: "Benchmark Node", elevationM: 22, synthetic: true, color: [37, 99, 235, 230] },
  { id: "FIX-PT-009", name: "Technical Fixture Point 09 (Ennasr)", coordinates: [10.1550, 36.8480], nodeClass: "Class B", category: "Regional Node", elevationM: 70, synthetic: true, color: [14, 165, 233, 230] },
  { id: "FIX-PT-010", name: "Technical Fixture Point 10 (Ben Arous)", coordinates: [10.2280, 36.7530], nodeClass: "Class B", category: "Regional Node", elevationM: 15, synthetic: true, color: [14, 165, 233, 230] },
  { id: "FIX-PT-011", name: "Technical Fixture Point 11 (Megrine)", coordinates: [10.2390, 36.7720], nodeClass: "Class C", category: "Local Node", elevationM: 28, synthetic: true, color: [100, 116, 139, 230] },
  { id: "FIX-PT-012", name: "Technical Fixture Point 12 (Manouba)", coordinates: [10.0650, 36.8110], nodeClass: "Class A", category: "Benchmark Node", elevationM: 45, synthetic: true, color: [37, 99, 235, 230] },

  // Bizerte & Northwest
  { id: "FIX-PT-013", name: "Technical Fixture Point 13 (Bizerte Port)", coordinates: [9.8730, 37.2740], nodeClass: "Class A", category: "Benchmark Node", elevationM: 6, synthetic: true, color: [37, 99, 235, 230] },
  { id: "FIX-PT-014", name: "Technical Fixture Point 14 (Menzel Bourguiba)", coordinates: [9.7910, 37.1520], nodeClass: "Class B", category: "Regional Node", elevationM: 12, synthetic: true, color: [14, 165, 233, 230] },
  { id: "FIX-PT-015", name: "Technical Fixture Point 15 (Ras Angela)", coordinates: [9.7430, 37.3440], nodeClass: "Class B", category: "Regional Node", elevationM: 55, synthetic: true, color: [14, 165, 233, 230] },
  { id: "FIX-PT-016", name: "Technical Fixture Point 16 (Tabarka Coast)", coordinates: [8.7560, 36.9580], nodeClass: "Class B", category: "Regional Node", elevationM: 10, synthetic: true, color: [14, 165, 233, 230] },
  { id: "FIX-PT-017", name: "Technical Fixture Point 17 (Béja)", coordinates: [9.1840, 36.7280], nodeClass: "Class B", category: "Regional Node", elevationM: 220, synthetic: true, color: [14, 165, 233, 230] },
  { id: "FIX-PT-018", name: "Technical Fixture Point 18 (Jendouba)", coordinates: [8.7800, 36.5020], nodeClass: "Class B", category: "Regional Node", elevationM: 140, synthetic: true, color: [14, 165, 233, 230] },

  // Cap Bon & Sahel
  { id: "FIX-PT-019", name: "Technical Fixture Point 19 (Nabeul)", coordinates: [10.7380, 36.4560], nodeClass: "Class A", category: "Benchmark Node", elevationM: 14, synthetic: true, color: [37, 99, 235, 230] },
  { id: "FIX-PT-020", name: "Technical Fixture Point 20 (Hammamet)", coordinates: [10.6150, 36.4000], nodeClass: "Class A", category: "Benchmark Node", elevationM: 12, synthetic: true, color: [37, 99, 235, 230] },
  { id: "FIX-PT-021", name: "Technical Fixture Point 21 (Yasmine)", coordinates: [10.5380, 36.3710], nodeClass: "Class C", category: "Local Node", elevationM: 5, synthetic: true, color: [100, 116, 139, 230] },
  { id: "FIX-PT-022", name: "Technical Fixture Point 22 (Kelibia)", coordinates: [11.0980, 36.8510], nodeClass: "Class B", category: "Regional Node", elevationM: 30, synthetic: true, color: [14, 165, 233, 230] },
  { id: "FIX-PT-023", name: "Technical Fixture Point 23 (Sousse North)", coordinates: [10.6410, 35.8340], nodeClass: "Class A", category: "Benchmark Node", elevationM: 8, synthetic: true, color: [37, 99, 235, 230] },
  { id: "FIX-PT-024", name: "Technical Fixture Point 24 (Sousse Centre)", coordinates: [10.6380, 35.8270], nodeClass: "Class C", category: "Local Node", elevationM: 15, synthetic: true, color: [100, 116, 139, 230] },
  { id: "FIX-PT-025", name: "Technical Fixture Point 25 (Port El Kantaoui)", coordinates: [10.5980, 35.8930], nodeClass: "Class B", category: "Regional Node", elevationM: 6, synthetic: true, color: [14, 165, 233, 230] },
  { id: "FIX-PT-026", name: "Technical Fixture Point 26 (Monastir)", coordinates: [10.8330, 35.7780], nodeClass: "Class A", category: "Benchmark Node", elevationM: 10, synthetic: true, color: [37, 99, 235, 230] },
  { id: "FIX-PT-027", name: "Technical Fixture Point 27 (Monastir Airport)", coordinates: [10.7550, 35.7580], nodeClass: "Class B", category: "Regional Node", elevationM: 4, synthetic: true, color: [14, 165, 233, 230] },
  { id: "FIX-PT-028", name: "Technical Fixture Point 28 (Mahdia)", coordinates: [11.0730, 35.5050], nodeClass: "Class B", category: "Regional Node", elevationM: 8, synthetic: true, color: [14, 165, 233, 230] },

  // Central Tunisia
  { id: "FIX-PT-029", name: "Technical Fixture Point 29 (Kairouan)", coordinates: [10.1030, 35.6810], nodeClass: "Class A", category: "Benchmark Node", elevationM: 65, synthetic: true, color: [37, 99, 235, 230] },
  { id: "FIX-PT-030", name: "Technical Fixture Point 30 (Kasserine)", coordinates: [8.8350, 35.1720], nodeClass: "Class B", category: "Regional Node", elevationM: 680, synthetic: true, color: [14, 165, 233, 230] },
  { id: "FIX-PT-031", name: "Technical Fixture Point 31 (Sidi Bouzid)", coordinates: [9.4850, 35.0380], nodeClass: "Class B", category: "Regional Node", elevationM: 320, synthetic: true, color: [14, 165, 233, 230] },
  { id: "FIX-PT-032", name: "Technical Fixture Point 32 (Siliana)", coordinates: [9.3710, 36.0850], nodeClass: "Class B", category: "Regional Node", elevationM: 430, synthetic: true, color: [14, 165, 233, 230] },
  { id: "FIX-PT-033", name: "Technical Fixture Point 33 (Le Kef)", coordinates: [8.7120, 36.1820], nodeClass: "Class B", category: "Regional Node", elevationM: 620, synthetic: true, color: [14, 165, 233, 230] },

  // Sfax & South
  { id: "FIX-PT-034", name: "Technical Fixture Point 34 (Sfax Centre)", coordinates: [10.7620, 34.7360], nodeClass: "Class A", category: "Benchmark Node", elevationM: 12, synthetic: true, color: [37, 99, 235, 230] },
  { id: "FIX-PT-035", name: "Technical Fixture Point 35 (Sfax Port)", coordinates: [10.7750, 34.7310], nodeClass: "Class A", category: "Benchmark Node", elevationM: 4, synthetic: true, color: [37, 99, 235, 230] },
  { id: "FIX-PT-036", name: "Technical Fixture Point 36 (Sfax North)", coordinates: [10.7420, 34.7680], nodeClass: "Class C", category: "Local Node", elevationM: 25, synthetic: true, color: [100, 116, 139, 230] },
  { id: "FIX-PT-037", name: "Technical Fixture Point 37 (Kerkennah)", coordinates: [11.2180, 34.7150], nodeClass: "Class B", category: "Regional Node", elevationM: 5, synthetic: true, color: [14, 165, 233, 230] },
  { id: "FIX-PT-038", name: "Technical Fixture Point 38 (Gabès Coast)", coordinates: [10.1150, 33.8880], nodeClass: "Class A", category: "Benchmark Node", elevationM: 6, synthetic: true, color: [37, 99, 235, 230] },
  { id: "FIX-PT-039", name: "Technical Fixture Point 39 (Gabès West)", coordinates: [10.0620, 33.8640], nodeClass: "Class B", category: "Regional Node", elevationM: 18, synthetic: true, color: [14, 165, 233, 230] },
  { id: "FIX-PT-040", name: "Technical Fixture Point 40 (Gafsa)", coordinates: [8.7840, 34.4250], nodeClass: "Class B", category: "Regional Node", elevationM: 300, synthetic: true, color: [14, 165, 233, 230] },
  { id: "FIX-PT-041", name: "Technical Fixture Point 41 (Tozeur)", coordinates: [8.1340, 33.9190], nodeClass: "Class B", category: "Regional Node", elevationM: 45, synthetic: true, color: [14, 165, 233, 230] },
  { id: "FIX-PT-042", name: "Technical Fixture Point 42 (Kébili)", coordinates: [8.9690, 33.7050], nodeClass: "Class B", category: "Regional Node", elevationM: 35, synthetic: true, color: [14, 165, 233, 230] },
  { id: "FIX-PT-043", name: "Technical Fixture Point 43 (Médenine)", coordinates: [10.4920, 33.3550], nodeClass: "Class B", category: "Regional Node", elevationM: 90, synthetic: true, color: [14, 165, 233, 230] },
  { id: "FIX-PT-044", name: "Technical Fixture Point 44 (Djerba Houmt Souk)", coordinates: [10.8580, 33.8760], nodeClass: "Class A", category: "Benchmark Node", elevationM: 8, synthetic: true, color: [37, 99, 235, 230] },
  { id: "FIX-PT-045", name: "Technical Fixture Point 45 (Djerba Midoun)", coordinates: [11.0250, 33.8210], nodeClass: "Class B", category: "Regional Node", elevationM: 12, synthetic: true, color: [14, 165, 233, 230] },
  { id: "FIX-PT-046", name: "Technical Fixture Point 46 (Tataouine)", coordinates: [10.4520, 32.9320], nodeClass: "Class B", category: "Regional Node", elevationM: 240, synthetic: true, color: [14, 165, 233, 230] },
  { id: "FIX-PT-047", name: "Technical Fixture Point 47 (Remada)", coordinates: [10.3980, 32.3160], nodeClass: "Class C", category: "Local Node", elevationM: 280, synthetic: true, color: [100, 116, 139, 230] },
  { id: "FIX-PT-048", name: "Technical Fixture Point 48 (Borj El Khadra)", coordinates: [9.5670, 30.2520], nodeClass: "Class C", category: "Local Node", elevationM: 350, synthetic: true, color: [100, 116, 139, 230] },
];

export const TECHNICAL_VECTOR_FIXTURE: GeoJSONFeatureCollection<GeoJSONPolygon> = {
  type: "FeatureCollection",
  features: [
    {
      type: "Feature",
      id: "FIX-AREA-001",
      properties: {
        id: "FIX-AREA-001",
        name: "Technical Fixture Area A (North)",
        category: "Category A",
        synthetic: true,
        areaKm2: 340.5,
      },
      geometry: {
        type: "Polygon",
        coordinates: [
          [
            [10.05, 36.72],
            [10.36, 36.72],
            [10.36, 36.92],
            [10.05, 36.92],
            [10.05, 36.72],
          ],
        ],
      },
    },
    {
      type: "Feature",
      id: "FIX-AREA-002",
      properties: {
        id: "FIX-AREA-002",
        name: "Technical Fixture Area B (East Central)",
        category: "Category B",
        synthetic: true,
        areaKm2: 820.0,
      },
      geometry: {
        type: "Polygon",
        coordinates: [
          [
            [10.45, 35.45],
            [10.95, 35.45],
            [10.95, 36.00],
            [10.45, 36.00],
            [10.45, 35.45],
          ],
        ],
      },
    },
    {
      type: "Feature",
      id: "FIX-AREA-003",
      properties: {
        id: "FIX-AREA-003",
        name: "Technical Fixture Area C (South Central)",
        category: "Category A",
        synthetic: true,
        areaKm2: 450.2,
      },
      geometry: {
        type: "Polygon",
        coordinates: [
          [
            [10.60, 34.65],
            [10.90, 34.65],
            [10.90, 34.90],
            [10.60, 34.90],
            [10.60, 34.65],
          ],
        ],
      },
    },
    {
      type: "Feature",
      id: "FIX-AREA-004",
      properties: {
        id: "FIX-AREA-004",
        name: "Technical Fixture Area D (South)",
        category: "Category B",
        synthetic: true,
        areaKm2: 610.8,
      },
      geometry: {
        type: "Polygon",
        coordinates: [
          [
            [10.35, 33.20],
            [11.15, 33.20],
            [11.15, 33.65],
            [10.35, 33.65],
            [10.35, 33.20],
          ],
        ],
      },
    },
  ],
};
