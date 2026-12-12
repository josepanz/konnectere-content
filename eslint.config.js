import { nest } from '@konnectere/eslint-config';

export default [...nest, { ignores: ['dist', 'coverage', 'src/generated', 'test/qa', 'scripts'] }];
