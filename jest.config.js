export default {
  testEnvironment: 'node',
  transform: {},
  moduleFileExtensions: ['js', 'mjs', 'json'],
  setupFiles: ['./test/setup.js'],
  collectCoverageFrom: ['src/**/*.js'],
  coverageProvider: 'v8',
  coverageThreshold: {
    global: { branches: 50, functions: 50, lines: 50, statements: 50 },
  },
  verbose: true,
  testMatch: ['<rootDir>/test/unit/**/*.test.js']
}
