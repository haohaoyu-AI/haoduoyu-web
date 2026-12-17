INSERT INTO matrix_audit(id,actor,action,entity_id,detail_json,created_at)
SELECT ?1,'user:'||u.id,'auth.bootstrap',u.id,
       json_object('kind','owner_migration_attestation_v1',
                   'reason','2026-12-18 迁移补登记，原始建站早于审计记录',
                   'performed_by','authorized-release-operator',
                   'user_created_at',u.created_at,
                   'recovery_date','2026-11-16','recovery_rowid',1145,
                   'evidence_run','50161073039','evidence_sha256',?2),?3
FROM matrix_users AS u
CROSS JOIN (
  SELECT count(*) AS n, count(julianday(created_at)) AS valid_times,
         min(julianday(created_at)) AS first_jd,
         sum(CASE WHEN lower(action) LIKE '%boot%' OR lower(action) LIKE '%setup%'
                    OR lower(action) LIKE '%init%' OR lower(action) LIKE '%register%'
                    OR lower(action) LIKE '%install%' OR lower(action) LIKE '%signup%'
                    OR lower(action) LIKE '%owner%' THEN 1 ELSE 0 END) AS suspects
  FROM matrix_audit
) AS a
WHERE (SELECT count(*) FROM matrix_users)=1
  AND (SELECT initialized FROM matrix_control WHERE id=1)=1
  AND u.id=?4 AND u.id=?5 AND u.id=?6 AND u.created_at=?7
  AND a.n=2897 AND a.valid_times=a.n AND a.suspects=0
  AND julianday(u.created_at)<a.first_jd AND julianday(?3)>a.first_jd
  AND date(?3,'+8 hours')='2026-12-18'
  AND length(?2)=64 AND ?2 NOT GLOB '*[^0-9a-f]*'
  AND EXISTS (SELECT 1 FROM matrix_audit WHERE rowid=1145
              AND actor='owner-recovery' AND action='auth.password_changed'
              AND entity_id=u.id AND substr(created_at,1,10)='2026-11-16')
  AND NOT EXISTS (SELECT 1 FROM matrix_audit WHERE action='auth.bootstrap')
  AND NOT EXISTS (SELECT 1 FROM sqlite_schema WHERE type='trigger' AND tbl_name='matrix_audit');
