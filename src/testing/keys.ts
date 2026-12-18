// Fake keys for tests. They open nothing; the 43 distinct characters give the leak scan something to find.
const TAIL = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQ';
export const TEST_ANON_KEY = 'fk_anon_test_' + TAIL;
export const TEST_SVC_KEY = 'fk_svc_test_' + TAIL;
