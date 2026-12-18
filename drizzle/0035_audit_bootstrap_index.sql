CREATE INDEX IF NOT EXISTS `matrix_audit_bootstrap` ON `matrix_audit` (`action`) WHERE `action` = 'auth.bootstrap';
