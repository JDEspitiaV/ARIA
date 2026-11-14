import { BodyMeasurements } from '../types';

export interface MeasurementReferenceEntry {
  key: keyof Omit<BodyMeasurements, 'updatedAt'>;
  labelEs: string;
  landmarkEs: string;
  howToMeasureEs: string;
  bilateral: boolean;
  unit: 'cm';
}

export const MEASUREMENT_REFERENCE: MeasurementReferenceEntry[] = [
  {
    key: 'neckCm',
    labelEs: 'Cuello',
    landmarkEs: 'Punto medio del cuello, en su parte más estrecha',
    howToMeasureEs: 'Circunferencia con cinta horizontal, sin presión.',
    bilateral: false,
    unit: 'cm'
  },
  {
    key: 'shoulderWidthCm',
    labelEs: 'Hombros (biacromial)',
    landmarkEs: 'De acromion a acromion',
    howToMeasureEs: 'Ancho máximo sobre los deltoides, cinta horizontal.',
    bilateral: false,
    unit: 'cm'
  },
  {
    key: 'chestCm',
    labelEs: 'Pecho',
    landmarkEs: 'Línea del pezón (M) / punto más prominente del busto (F)',
    howToMeasureEs: 'Circunferencia con cinta horizontal, brazos relajados.',
    bilateral: false,
    unit: 'cm'
  },
  {
    key: 'waistCm',
    labelEs: 'Cintura',
    landmarkEs: 'Cresta ilíaca, punto más estrecho del torso',
    howToMeasureEs: 'Circunferencia en espiración suave.',
    bilateral: false,
    unit: 'cm'
  },
  {
    key: 'hipsCm',
    labelEs: 'Cadera',
    landmarkEs: 'Máxima protrusión glútea',
    howToMeasureEs: 'Circunferencia, pies juntos.',
    bilateral: false,
    unit: 'cm'
  },
  {
    key: 'bicepsCm',
    labelEs: 'Bíceps (contraído)',
    landmarkEs: 'Punto medio entre acromion y olecranon, brazo flexionado 90°',
    howToMeasureEs: 'Circunferencia máxima.',
    bilateral: true,
    unit: 'cm'
  },
  {
    key: 'forearmCm',
    labelEs: 'Antebrazo',
    landmarkEs: 'Máxima circunferencia por debajo del codo, puño cerrado',
    howToMeasureEs: 'Circunferencia máxima con puño cerrado.',
    bilateral: true,
    unit: 'cm'
  },
  {
    key: 'wristCm',
    labelEs: 'Muñeca',
    landmarkEs: 'Distal al proceso estiloides del cúbito',
    howToMeasureEs: 'Circunferencia.',
    bilateral: true,
    unit: 'cm'
  },
  {
    key: 'thighCm',
    labelEs: 'Muslo',
    landmarkEs: 'Punto medio entre pliegue inguinal y borde superior de la rótula',
    howToMeasureEs: 'Circunferencia máxima, de pie, peso repartido.',
    bilateral: true,
    unit: 'cm'
  },
  {
    key: 'calfCm',
    labelEs: 'Pantorrilla',
    landmarkEs: 'Máxima circunferencia del gastrocnemio, de pie',
    howToMeasureEs: 'Circunferencia máxima.',
    bilateral: true,
    unit: 'cm'
  },
  {
    key: 'ankleCm',
    labelEs: 'Tobillo',
    landmarkEs: 'Punto más estrecho por encima del maléolo lateral',
    howToMeasureEs: 'Circunferencia mínima.',
    bilateral: true,
    unit: 'cm'
  },
  {
    key: 'handLengthCm',
    labelEs: 'Longitud de mano',
    landmarkEs: 'Desde el pliegue de la muñeca hasta el extremo del dedo medio',
    howToMeasureEs: 'Regla o cinta métrica en línea recta, palma abierta.',
    bilateral: true,
    unit: 'cm'
  },
  {
    key: 'footLengthCm',
    labelEs: 'Longitud de pie',
    landmarkEs: 'Desde el talón hasta el extremo del dedo más largo',
    howToMeasureEs: 'De pie, peso sobre el pie medido.',
    bilateral: true,
    unit: 'cm'
  },
  {
    key: 'femurLengthCm',
    labelEs: 'Longitud de fémur',
    landmarkEs: 'Del trocánter mayor a la línea articular lateral de la rodilla',
    howToMeasureEs: 'De pie, pierna recta.',
    bilateral: true,
    unit: 'cm'
  },
  {
    key: 'tibiaLengthCm',
    labelEs: 'Longitud de tibia',
    landmarkEs: 'De la línea articular lateral de la rodilla al maléolo lateral',
    howToMeasureEs: 'De pie, pierna recta.',
    bilateral: true,
    unit: 'cm'
  },
  {
    key: 'armSpanCm',
    labelEs: 'Envergadura (arm span)',
    landmarkEs: 'De punta de dedo medio a punta de dedo medio',
    howToMeasureEs: 'Brazos en cruz, medir distancia total.',
    bilateral: false,
    unit: 'cm'
  }
];
