// Deterministic baseline environment for all tests. Individual tests that need
// different values call parseEnvironment() with their own object.
process.env.NODE_ENV = 'test';
process.env.LOG_LEVEL = 'silent';
process.env.DATABASE_URL ??= 'postgresql://moneymate:moneymate@localhost:47103/moneymate_test';
