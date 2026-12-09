const { createDefaultPreset } = require('ts-jest');

const tsJestTransformCfg = createDefaultPreset().transform;

/** @type {import("jest").Config} **/
module.exports = {
	testEnvironment: 'node',
	transform: {
		...tsJestTransformCfg,
	},
	setupFilesAfterEnv: ['<rootDir>/jest.setup.ts'],

	testPathIgnorePatterns: [
		'<rootDir>/node_modules/',
		'<rootDir>/__tests__/helpers/',
		'<rootDir>/__tests__/fixtures/',
		'<rootDir>/dist/',
	],
	modulePathIgnorePatterns: ['<rootDir>/dist/'],
};
