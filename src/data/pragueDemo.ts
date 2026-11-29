import { haversineMeters, lerp } from '../utils/geo';

interface AnchorPoint {
  lat: number;
  lng: number;
}

interface PathPointJson {
  point: string;
  time: string;
}

type DemoActivityType =
  | 'WALKING'
  | 'IN_TRAM'
  | 'IN_SUBWAY'
  | 'IN_BUS'
  | 'IN_TRAIN'
  | 'IN_PASSENGER_VEHICLE'
  | 'CYCLING'
  | 'FLYING';

function buildSmoothTimedPath(
  anchors: AnchorPoint[],
  startIso: string,
  endIso: string,
  samplesPerSegment = 6
): { timelinePath: PathPointJson[]; distanceMeters: number } {
  const startMs = Date.parse(startIso);
  const endMs = Date.parse(endIso);

  const dense: AnchorPoint[] = [];
  for (let i = 0; i < anchors.length - 1; i++) {
    const a = anchors[i];
    const b = anchors[i + 1];
    const prev = anchors[Math.max(0, i - 1)];
    const next = anchors[Math.min(anchors.length - 1, i + 2)];

    for (let s = 0; s < samplesPerSegment; s++) {
      const t = s / samplesPerSegment;
      const t2 = t * t;
      const t3 = t2 * t;
      const lat =
        0.5 *
        (2 * a.lat +
          (-prev.lat + b.lat) * t +
          (2 * prev.lat - 5 * a.lat + 4 * b.lat - next.lat) * t2 +
          (-prev.lat + 3 * a.lat - 3 * b.lat + next.lat) * t3);
      const lng =
        0.5 *
        (2 * a.lng +
          (-prev.lng + b.lng) * t +
          (2 * prev.lng - 5 * a.lng + 4 * b.lng - next.lng) * t2 +
          (-prev.lng + 3 * a.lng - 3 * b.lng + next.lng) * t3);
      dense.push({ lat, lng });
    }
  }
  dense.push(anchors[anchors.length - 1]);

  const cumDist: number[] = [0];
  for (let i = 1; i < dense.length; i++) {
    cumDist.push(
      cumDist[i - 1] +
        haversineMeters(
          dense[i - 1].lat,
          dense[i - 1].lng,
          dense[i].lat,
          dense[i].lng
        )
    );
  }
  const totalDist = cumDist[cumDist.length - 1] || 1;

  const timelinePath: PathPointJson[] = dense.map((pt, idx) => {
    const dRatio = cumDist[idx] / totalDist;
    const eased = 0.72 * dRatio + 0.28 * (0.5 - 0.5 * Math.cos(Math.PI * dRatio));
    const ts = Math.round(lerp(startMs, endMs, eased));
    return {
      point: `geo:${pt.lat.toFixed(6)},${pt.lng.toFixed(6)}`,
      time: new Date(ts).toISOString(),
    };
  });

  return {
    timelinePath,
    distanceMeters: Math.round(totalDist),
  };
}

function demoVisit(
  name: string,
  semanticType: string,
  coord: AnchorPoint,
  startTime: string,
  endTime: string
) {
  return {
    startTime,
    endTime,
    visit: {
      hierarchyLevel: 0,
      probability: 0.97,
      topCandidate: {
        placeName: name,
        semanticType,
        probability: 0.95,
        placeLocation: {
          latLng: `geo:${coord.lat.toFixed(6)},${coord.lng.toFixed(6)}`,
        },
      },
    },
  };
}

function demoActivity(
  type: DemoActivityType,
  anchors: AnchorPoint[],
  startTime: string,
  endTime: string,
  samplesPerSegment = 6
) {
  const { timelinePath, distanceMeters } = buildSmoothTimedPath(
    anchors,
    startTime,
    endTime,
    samplesPerSegment
  );
  const first = anchors[0];
  const last = anchors[anchors.length - 1];

  return {
    startTime,
    endTime,
    timelinePath,
    activity: {
      start: { latLng: `geo:${first.lat.toFixed(6)},${first.lng.toFixed(6)}` },
      end: { latLng: `geo:${last.lat.toFixed(6)},${last.lng.toFixed(6)}` },
      distanceMeters,
      topCandidate: {
        type,
        probability: 0.96,
      },
    },
  };
}

/**
 * Generates a curated 3-day Prague & Central Bohemia multi-modal Google
 * On-Device Timeline.json demo dataset. Day 1 spans Golden Hour into lit
 * evening city lights across Prague Castle, Charles Bridge, Old Town Square,
 * Tram 22 along the Vltava, Náplavka Riverside, Vyšehrad, and Metro C.
 */
export function createPragueDemoTimelineJson(): string {
  const semanticSegments = [
    // =========================================================================
    // DAY 1 (Latest): 2025-10-20 — Prague Golden Hour to City Lights
    // =========================================================================
    demoVisit(
      'Prague Castle Courtyard',
      'LANDMARK',
      { lat: 50.0909, lng: 14.4005 },
      '2025-10-20T15:30:00.000+02:00',
      '2025-10-20T15:52:00.000+02:00'
    ),
    demoActivity(
      'WALKING',
      [
        { lat: 50.0909, lng: 14.4005 },
        { lat: 50.0897, lng: 14.4036 },
        { lat: 50.0884, lng: 14.4059 },
        { lat: 50.0875, lng: 14.4079 },
        { lat: 50.0869, lng: 14.4096 },
        { lat: 50.0865, lng: 14.4114 }, // Charles Bridge West Tower
        { lat: 50.0864, lng: 14.4135 }, // Mid Charles Bridge
        { lat: 50.0863, lng: 14.4152 }, // Old Town Bridge Tower
        { lat: 50.0865, lng: 14.4177 }, // Karlova St
        { lat: 50.0871, lng: 14.4195 },
        { lat: 50.0875, lng: 14.4213 }, // Old Town Square
      ],
      '2025-10-20T15:52:00.000+02:00',
      '2025-10-20T16:28:00.000+02:00',
      6
    ),
    demoVisit(
      'Old Town Astronomical Clock',
      'LANDMARK',
      { lat: 50.0875, lng: 14.4213 },
      '2025-10-20T16:28:00.000+02:00',
      '2025-10-20T16:54:00.000+02:00'
    ),
    demoActivity(
      'IN_TRAM',
      [
        { lat: 50.0875, lng: 14.4213 },
        { lat: 50.0852, lng: 14.4184 },
        { lat: 50.0825, lng: 14.4158 },
        { lat: 50.0812, lng: 14.4137 }, // National Theatre
        { lat: 50.0785, lng: 14.4139 },
        { lat: 50.0755, lng: 14.4143 }, // Dancing House
        { lat: 50.0725, lng: 14.4148 }, // Náplavka Riverside
      ],
      '2025-10-20T16:54:00.000+02:00',
      '2025-10-20T17:12:00.000+02:00',
      6
    ),
    demoVisit(
      'Náplavka Vltava Embankment',
      'WATERFRONT',
      { lat: 50.0725, lng: 14.4148 },
      '2025-10-20T17:12:00.000+02:00',
      '2025-10-20T17:58:00.000+02:00'
    ),
    demoActivity(
      'CYCLING',
      [
        { lat: 50.0725, lng: 14.4148 },
        { lat: 50.0702, lng: 14.4152 },
        { lat: 50.0676, lng: 14.4161 },
        { lat: 50.0652, lng: 14.4173 },
        { lat: 50.0644, lng: 14.4194 }, // Vyšehrad Ramparts
      ],
      '2025-10-20T17:58:00.000+02:00',
      '2025-10-20T18:16:00.000+02:00',
      6
    ),
    demoVisit(
      'Vyšehrad Basilica Terrace',
      'SCENIC_LOOKOUT',
      { lat: 50.0644, lng: 14.4194 },
      '2025-10-20T18:16:00.000+02:00',
      '2025-10-20T18:56:00.000+02:00'
    ),
    demoActivity(
      'IN_SUBWAY',
      [
        { lat: 50.0644, lng: 14.4194 },
        { lat: 50.0631, lng: 14.4304 }, // Vyšehrad Metro C
        { lat: 50.0754, lng: 14.4302 }, // I. P. Pavlova
        { lat: 50.0794, lng: 14.4312 }, // Muzeum
        { lat: 50.0835, lng: 14.4351 }, // Hlavní nádraží
      ],
      '2025-10-20T18:56:00.000+02:00',
      '2025-10-20T19:14:00.000+02:00',
      7
    ),
    demoVisit(
      'Prague Main Station (Hlavní nádraží)',
      'TRANSIT_STATION',
      { lat: 50.0835, lng: 14.4351 },
      '2025-10-20T19:14:00.000+02:00',
      '2025-10-20T19:40:00.000+02:00'
    ),

    // =========================================================================
    // DAY 2: 2025-10-19 — Letná Park Panorama & Karlštejn Rail Excursion
    // =========================================================================
    demoVisit(
      'Letná Metronome Overlook',
      'PARK',
      { lat: 50.0947, lng: 14.4159 },
      '2025-10-19T09:10:00.000+02:00',
      '2025-10-19T09:38:00.000+02:00'
    ),
    demoActivity(
      'WALKING',
      [
        { lat: 50.0947, lng: 14.4159 },
        { lat: 50.0933, lng: 14.4201 },
        { lat: 50.0912, lng: 14.4244 },
        { lat: 50.0891, lng: 14.4287 },
        { lat: 50.0879, lng: 14.4319 }, // Masarykovo nádraží
      ],
      '2025-10-19T09:38:00.000+02:00',
      '2025-10-19T10:04:00.000+02:00',
      5
    ),
    demoActivity(
      'IN_TRAIN',
      [
        { lat: 50.0879, lng: 14.4319 },
        { lat: 50.0728, lng: 14.4208 },
        { lat: 50.0615, lng: 14.4086 }, // Smíchov Station
        { lat: 50.0255, lng: 14.3958 }, // Velká Chuchle
        { lat: 49.9862, lng: 14.3612 }, // Radotín
        { lat: 49.9571, lng: 14.2948 }, // Černošice
        { lat: 49.9388, lng: 14.2361 }, // Řevnice
        { lat: 49.9355, lng: 14.1879 }, // Karlštejn
      ],
      '2025-10-19T10:04:00.000+02:00',
      '2025-10-19T10:48:00.000+02:00',
      7
    ),
    demoVisit(
      'Karlštejn Castle Hill',
      'LANDMARK',
      { lat: 49.9395, lng: 14.1881 },
      '2025-10-19T10:48:00.000+02:00',
      '2025-10-19T12:35:00.000+02:00'
    ),
    demoActivity(
      'IN_BUS',
      [
        { lat: 49.9395, lng: 14.1881 },
        { lat: 49.9632, lng: 14.2412 },
        { lat: 49.9985, lng: 14.3241 },
        { lat: 50.0428, lng: 14.3695 },
        { lat: 50.0685, lng: 14.4041 }, // Anděl Bus Hub
      ],
      '2025-10-19T12:35:00.000+02:00',
      '2025-10-19T13:22:00.000+02:00',
      6
    ),
    demoVisit(
      'Smíchov Riverside Café',
      'CAFE',
      { lat: 50.0685, lng: 14.4041 },
      '2025-10-19T13:22:00.000+02:00',
      '2025-10-19T14:05:00.000+02:00'
    ),

    // =========================================================================
    // DAY 3: 2025-10-18 — Vinohrady Sunset & Strahov Scenic Drive
    // =========================================================================
    demoVisit(
      'Wenceslas Square Upper Terrace',
      'PLAZA',
      { lat: 50.0803, lng: 14.4293 },
      '2025-10-18T16:15:00.000+02:00',
      '2025-10-18T16:35:00.000+02:00'
    ),
    demoActivity(
      'IN_TRAM',
      [
        { lat: 50.0803, lng: 14.4293 },
        { lat: 50.0784, lng: 14.4368 },
        { lat: 50.0778, lng: 14.4439 },
        { lat: 50.0781, lng: 14.4508 }, // Jiřího z Poděbrad
      ],
      '2025-10-18T16:35:00.000+02:00',
      '2025-10-18T16:50:00.000+02:00',
      5
    ),
    demoVisit(
      'Riegrovy Sady Sunset Lawn',
      'PARK',
      { lat: 50.0806, lng: 14.4426 },
      '2025-10-18T16:50:00.000+02:00',
      '2025-10-18T17:45:00.000+02:00'
    ),
    demoActivity(
      'IN_PASSENGER_VEHICLE',
      [
        { lat: 50.0806, lng: 14.4426 },
        { lat: 50.0865, lng: 14.4362 },
        { lat: 50.0928, lng: 14.4275 },
        { lat: 50.0964, lng: 14.4112 },
        { lat: 50.0942, lng: 14.3958 },
        { lat: 50.0863, lng: 14.3893 }, // Strahov Monastery
      ],
      '2025-10-18T17:45:00.000+02:00',
      '2025-10-18T18:10:00.000+02:00',
      6
    ),
    demoVisit(
      'Strahov Monastery Panorama',
      'SCENIC_LOOKOUT',
      { lat: 50.0863, lng: 14.3893 },
      '2025-10-18T18:10:00.000+02:00',
      '2025-10-18T18:55:00.000+02:00'
    ),
  ];

  return JSON.stringify({ semanticSegments });
}
