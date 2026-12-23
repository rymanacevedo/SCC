import type { ColoradoArea, WorkMode } from '../../../shared/schemas/jobs.ts';

export type AreaDefinition = {
  /** Central city for a provider that takes one place; absent for the whole state. */
  hub?: string;
  /** Search radius around the hub, for a provider that takes one. */
  radiusKm?: number;
  /** Every city the area covers. Empty for the whole state. */
  cities: readonly string[];
};

export const AREA_TABLE: Readonly<Record<ColoradoArea, AreaDefinition>> = {
  'all-colorado': { cities: [] },
  'denver-metro': {
    hub: 'Denver',
    radiusKm: 40,
    cities: [
      'Denver',
      'Aurora',
      'Lakewood',
      'Thornton',
      'Arvada',
      'Westminster',
      'Centennial',
      'Littleton',
      'Englewood',
      'Commerce City',
      'Northglenn',
      'Brighton',
      'Golden',
      'Wheat Ridge',
      'Parker',
      'Castle Rock',
      'Castle Pines',
      'Lone Tree',
      'Highlands Ranch',
      'Greenwood Village',
      'Cherry Hills Village',
      'Federal Heights',
      'Glendale',
      'Sheridan',
      'Edgewater',
      'Buckley AFB',
      'Buckley SFB',
      'Buckley Space Force Base',
    ],
  },
  'boulder-broomfield': {
    hub: 'Boulder',
    radiusKm: 26,
    cities: [
      'Boulder',
      'Broomfield',
      'Louisville',
      'Lafayette',
      'Longmont',
      'Superior',
      'Erie',
      'Niwot',
      'Lyons',
      'Nederland',
    ],
  },
  'colorado-springs': {
    hub: 'Colorado Springs',
    radiusKm: 40,
    cities: [
      'Colorado Springs',
      'Fountain',
      'Monument',
      'Manitou Springs',
      'Security',
      'Widefield',
      'Falcon',
      'Peyton',
      'Woodland Park',
      'Fort Carson',
      'Peterson AFB',
      'Peterson SFB',
      'Peterson Space Force Base',
      'Schriever AFB',
      'Schriever SFB',
      'Schriever Space Force Base',
      'Air Force Academy',
      'USAF Academy',
    ],
  },
  'fort-collins-northern-co': {
    hub: 'Fort Collins',
    radiusKm: 40,
    cities: [
      'Fort Collins',
      'Loveland',
      'Greeley',
      'Windsor',
      'Evans',
      'Berthoud',
      'Johnstown',
      'Milliken',
      'Wellington',
      'Timnath',
      'Severance',
      'Eaton',
      'Estes Park',
    ],
  },
  pueblo: {
    hub: 'Pueblo',
    radiusKm: 40,
    cities: ['Pueblo', 'Pueblo West', 'Avondale', 'Boone', 'Beulah'],
  },
  'grand-junction': {
    hub: 'Grand Junction',
    radiusKm: 40,
    cities: [
      'Grand Junction',
      'Clifton',
      'Fruita',
      'Palisade',
      'Loma',
      'Mack',
      'Orchard Mesa',
    ],
  },
};

/** The one place a private-sector search names. A remote search covers the whole state. */
export function searchPlace({
  area,
  workMode,
}: {
  area: ColoradoArea;
  workMode: WorkMode;
}) {
  const { hub, radiusKm } =
    AREA_TABLE[workMode === 'remote' ? 'all-colorado' : area];
  return { place: hub ? `${hub}, Colorado` : 'Colorado', radiusKm };
}
