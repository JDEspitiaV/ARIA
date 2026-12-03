import { BodyMeasurements, TargetEvent, getTargetEventNames } from '../types';

export type MeasurementType = 'length' | 'width';
export type MeasurementEventCategory =
  | 'sprints'
  | 'jumps'
  | 'throws'
  | 'middle_distance'
  | 'combined';

export interface MeasurementReferenceEntry {
  key: keyof Omit<BodyMeasurements, 'updatedAt'>;
  labelEs: string;
  landmarkEs: string;
  howToMeasureEs: string;
  bilateral: boolean;
  measurementType: MeasurementType;
  applicableEvents: MeasurementEventCategory[];
  unit: 'cm';
}

export const MEASUREMENT_REFERENCE: MeasurementReferenceEntry[] = [
  // LENGTHS (Palancas y segmentos óseos)
  {
    key: 'armSpanCm',
    labelEs: 'Envergadura (Arm Span)',
    landmarkEs: 'De punta de dedo medio a punta de dedo medio',
    howToMeasureEs: 'Brazos en cruz horizontalmente contra pared, medir distancia total.',
    bilateral: false,
    measurementType: 'length',
    applicableEvents: ['sprints', 'jumps', 'throws', 'middle_distance', 'combined'],
    unit: 'cm'
  },
  {
    key: 'femurLengthCm',
    labelEs: 'Longitud de Fémur',
    landmarkEs: 'Del trocánter mayor a la línea articular lateral de la rodilla',
    howToMeasureEs: 'De pie o sentado a 90°, cinta paralela al eje femoral.',
    bilateral: true,
    measurementType: 'length',
    applicableEvents: ['sprints', 'jumps', 'middle_distance', 'combined'],
    unit: 'cm'
  },
  {
    key: 'tibiaLengthCm',
    labelEs: 'Longitud de Tibia',
    landmarkEs: 'De la línea articular lateral de la rodilla al maléolo lateral',
    howToMeasureEs: 'De pie con pierna recta, medir distancia vertical externa.',
    bilateral: true,
    measurementType: 'length',
    applicableEvents: ['sprints', 'jumps', 'middle_distance', 'combined'],
    unit: 'cm'
  },
  {
    key: 'humerusLengthCm',
    labelEs: 'Longitud de Húmero',
    landmarkEs: 'Del borde lateral del acromion al olécranon / epicóndilo lateral',
    howToMeasureEs: 'Brazo relajado al costado o codo a 90°, medir segmento braquial.',
    bilateral: true,
    measurementType: 'length',
    applicableEvents: ['throws', 'combined'],
    unit: 'cm'
  },
  {
    key: 'handLengthCm',
    labelEs: 'Longitud de Mano',
    landmarkEs: 'Desde el pliegue distal de la muñeca hasta la punta del dedo medio',
    howToMeasureEs: 'Regla o cinta métrica en línea recta con la palma extendida.',
    bilateral: true,
    measurementType: 'length',
    applicableEvents: ['throws', 'combined'],
    unit: 'cm'
  },

  // WIDTHS & CIRCUMFERENCES (Anchos y perímetros funcionales)
  {
    key: 'thighCm',
    labelEs: 'Circunferencia de Muslo',
    landmarkEs: 'Punto medio entre pliegue inguinal y borde superior de la rótula',
    howToMeasureEs: 'De pie, musculatura relajada y peso repartido en ambos pies.',
    bilateral: true,
    measurementType: 'width',
    applicableEvents: ['sprints', 'jumps', 'middle_distance', 'combined'],
    unit: 'cm'
  },
  {
    key: 'calfCm',
    labelEs: 'Circunferencia de Pantorrilla',
    landmarkEs: 'Máxima circunferencia del complejo gastrocnemio-sóleo',
    howToMeasureEs: 'De pie con peso repartido, cinta horizontal en el perímetro máximo.',
    bilateral: true,
    measurementType: 'width',
    applicableEvents: ['sprints', 'jumps', 'middle_distance', 'combined'],
    unit: 'cm'
  },
  {
    key: 'ankleCm',
    labelEs: 'Tobillo (Ankle)',
    landmarkEs: 'Punto más estrecho por encima del maléolo lateral',
    howToMeasureEs: 'Circunferencia mínima o ancho maleolar sin compresión.',
    bilateral: true,
    measurementType: 'width',
    applicableEvents: ['sprints', 'jumps', 'middle_distance', 'combined'],
    unit: 'cm'
  },
  {
    key: 'shoulderWidthCm',
    labelEs: 'Ancho Biacromial (Hombros)',
    landmarkEs: 'De borde lateral del acromion izquierdo al derecho',
    howToMeasureEs: 'De pie y relajado, medir distancia lineal biacromial por la espalda.',
    bilateral: false,
    measurementType: 'width',
    applicableEvents: ['throws', 'combined'],
    unit: 'cm'
  },
  {
    key: 'chestCm',
    labelEs: 'Pecho (Torax)',
    landmarkEs: 'Línea mesoesternal a la altura del cuarto espacio intercostal',
    howToMeasureEs: 'Circunferencia horizontal tras espiración normal, brazos relajados.',
    bilateral: false,
    measurementType: 'width',
    applicableEvents: ['throws', 'combined'],
    unit: 'cm'
  },
  {
    key: 'waistCm',
    labelEs: 'Cintura (Core / Tronco)',
    landmarkEs: 'Punto medio entre reborde costal inferior y cresta ilíaca',
    howToMeasureEs: 'Circunferencia horizontal en espiración suave, sin comprimir.',
    bilateral: false,
    measurementType: 'width',
    applicableEvents: ['throws', 'combined'],
    unit: 'cm'
  }
];

function mapEventToCategory(eventName: string): MeasurementEventCategory | null {
  const lower = (eventName || '').trim().toLowerCase();
  if (!lower) return null;

  if (lower.includes('decathlon') || lower.includes('heptathlon') || lower.includes('pentathlon')) {
    return 'combined';
  }
  if (
    lower.includes('shot put') ||
    lower.includes('discus') ||
    lower.includes('hammer') ||
    lower.includes('javelin') ||
    lower.includes('bala') ||
    lower.includes('peso') ||
    lower.includes('disco') ||
    lower.includes('martillo') ||
    lower.includes('jabalina') ||
    lower.includes('throw') ||
    lower.includes('lanzamiento')
  ) {
    return 'throws';
  }
  if (
    lower.includes('jump') ||
    lower.includes('vault') ||
    lower.includes('salto') ||
    lower.includes('garrocha') ||
    lower.includes('pértiga') ||
    lower.includes('pertiga')
  ) {
    return 'jumps';
  }
  if (
    lower.includes('800') ||
    lower.includes('1500') ||
    lower.includes('3000') ||
    lower.includes('5000') ||
    lower.includes('10000') ||
    lower.includes('mile') ||
    lower.includes('milla') ||
    lower.includes('steeple') ||
    lower.includes('middle') ||
    lower.includes('fondo')
  ) {
    return 'middle_distance';
  }
  if (
    lower.includes('60m') ||
    lower.includes('100m') ||
    lower.includes('200m') ||
    lower.includes('300m') ||
    lower.includes('400m') ||
    lower.includes('hurdle') ||
    lower.includes('valla') ||
    lower.includes('sprint') ||
    lower.includes('velocidad')
  ) {
    return 'sprints';
  }

  return null;
}

/**
 * Filters MEASUREMENT_REFERENCE entries by the athlete's target events.
 * - Includes all measurements when targetEvents contains Decathlon or Heptathlon.
 * - Otherwise maps each event to its category and returns the combined, deduplicated list.
 */
export function getMeasurementsForEvents(
  targetEvents: Array<TargetEvent | string> = []
): MeasurementReferenceEntry[] {
  const eventNames = getTargetEventNames(targetEvents);
  if (eventNames.length === 0) {
    return [...MEASUREMENT_REFERENCE];
  }

  const hasCombined = eventNames.some((ev) => {
    const lower = ev.toLowerCase();
    return lower.includes('decathlon') || lower.includes('heptathlon');
  });
  if (hasCombined) {
    return [...MEASUREMENT_REFERENCE];
  }

  const categories = new Set<MeasurementEventCategory>();
  for (const ev of eventNames) {
    const cat = mapEventToCategory(ev);
    if (cat === 'combined') {
      return [...MEASUREMENT_REFERENCE];
    }
    if (cat) {
      categories.add(cat);
    }
  }

  if (categories.size === 0) {
    return [...MEASUREMENT_REFERENCE];
  }

  return MEASUREMENT_REFERENCE.filter((entry) =>
    entry.applicableEvents.some((cat) => categories.has(cat))
  );
}
