;; CreditLedger.clar
;; Core contract for maintaining a global ledger of academic credit transfers
;; Handles recording, verification, and management of transferred credits
;; Ensures immutability, prevents double-counting, and provides robust querying

;; Constants
(define-constant ERR-UNAUTHORIZED u100)
(define-constant ERR-INVALID-STUDENT u101)
(define-constant ERR-INVALID-INSTITUTION u102)
(define-constant ERR-INVALID-COURSE u103)
(define-constant ERR-INVALID-TRANSFER u104)
(define-constant ERR-TRANSFER-EXISTS u105)
(define-constant ERR-INSUFFICIENT-CREDITS u106)
(define-constant ERR-EXPIRED-TRANSFER u107)
(define-constant ERR-PAUSED u108)
(define-constant ERR-INVALID-AMOUNT u109)
(define-constant ERR-NOT-APPROVED u110)
(define-constant ERR-ALREADY-REVOKED u111)
(define-constant ERR-INVALID-STATUS u112)
(define-constant ERR-METADATA-TOO-LONG u113)
(define-constant MAX-METADATA-LEN u500)
(define-constant MAX-HISTORY-LEN u50) ;; Max transfer history entries per student

;; Data Variables
(define-data-var contract-owner principal tx-sender)
(define-data-var paused bool false)
(define-data-var total-transfers uint u0)
(define-data-var transfer-fee uint u1000000) ;; Microstacks fee for transfers

;; Data Maps
(define-map student-credits
  { student: principal, institution: principal }
  { credits: uint, last-updated: uint }
)

(define-map transfer-records
  { transfer-id: uint }
  {
    student: principal,
    source-institution: principal,
    target-institution: principal,
    course-id: (buff 32),
    credits: uint,
    status: (string-ascii 20), ;; "pending", "approved", "rejected", "revoked"
    timestamp: uint,
    approver: principal,
    metadata: (string-utf8 500),
    expiry: (optional uint)
  }
)

(define-map student-transfer-history
  { student: principal }
  { transfers: (list 50 uint) } ;; List of transfer-ids
)

(define-map course-equivalencies
  { source-course: (buff 32), target-institution: principal }
  { equivalent-course: (buff 32), credit-multiplier: uint } ;; Multiplier for credit conversion, e.g., 100 for 1:1
)

(define-map approved-institutions
  { institution: principal }
  { verified: bool, verification-timestamp: uint }
)

(define-map transfer-approvals
  { transfer-id: uint }
  { approved-by: principal, approval-timestamp: uint }
)

;; Private Functions
(define-private (is-owner (caller principal))
  (is-eq caller (var-get contract-owner))
)

(define-private (is-approved-institution (institution principal))
  (match (map-get? approved-institutions {institution: institution})
    entry (get verified entry)
    false
  )
)

(define-private (append-to-history (student principal) (transfer-id uint))
  (let ((current-history (default-to {transfers: (list)} (map-get? student-transfer-history {student: student}))))
    (if (>= (len (get transfers current-history)) MAX-HISTORY-LEN)
      (err ERR-INVALID-TRANSFER) ;; History limit reached
      (ok (map-set student-transfer-history {student: student} {transfers: (unwrap-panic (as-max-len? (append (get transfers current-history) transfer-id) u50))})))
  )
)

;; Public Functions
(define-public (set-owner (new-owner principal))
  (if (is-owner tx-sender)
    (ok (var-set contract-owner new-owner))
    (err ERR-UNAUTHORIZED)
  )
)

(define-public (pause-contract)
  (if (is-owner tx-sender)
    (ok (var-set paused true))
    (err ERR-UNAUTHORIZED)
  )
)

(define-public (unpause-contract)
  (if (is-owner tx-sender)
    (ok (var-set paused false))
    (err ERR-UNAUTHORIZED)
  )
)

(define-public (set-transfer-fee (new-fee uint))
  (if (is-owner tx-sender)
    (ok (var-set transfer-fee new-fee))
    (err ERR-UNAUTHORIZED)
  )
)

(define-public (add-approved-institution (institution principal))
  (if (is-owner tx-sender)
    (ok (map-set approved-institutions {institution: institution} {verified: true, verification-timestamp: block-height}))
    (err ERR-UNAUTHORIZED)
  )
)

(define-public (remove-approved-institution (institution principal))
  (if (is-owner tx-sender)
    (ok (map-set approved-institutions {institution: institution} {verified: false, verification-timestamp: block-height}))
    (err ERR-UNAUTHORIZED)
  )
)

(define-public (record-transfer 
  (student principal) 
  (source-institution principal) 
  (target-institution principal) 
  (course-id (buff 32)) 
  (credits uint) 
  (metadata (string-utf8 500))
  (expiry (optional uint)))
  (let ((transfer-id (+ (var-get total-transfers) u1)))
    (if (var-get paused) (err ERR-PAUSED)
      (if (or (not (is-approved-institution source-institution)) (not (is-approved-institution target-institution)))
        (err ERR-INVALID-INSTITUTION)
        (if (<= credits u0) (err ERR-INVALID-AMOUNT)
          (if (> (len metadata) MAX-METADATA-LEN) (err ERR-METADATA-TOO-LONG)
            (begin
              (try! (stx-transfer? (var-get transfer-fee) tx-sender (var-get contract-owner)))
              (map-set transfer-records {transfer-id: transfer-id}
                {
                  student: student,
                  source-institution: source-institution,
                  target-institution: target-institution,
                  course-id: course-id,
                  credits: credits,
                  status: "pending",
                  timestamp: block-height,
                  approver: tx-sender,
                  metadata: metadata,
                  expiry: expiry
                }
              )
              (try! (append-to-history student transfer-id))
              (var-set total-transfers transfer-id)
              (ok transfer-id)
            )
          )
        )
      )
    )
  )
)

(define-public (approve-transfer (transfer-id uint))
  (let ((record (unwrap! (map-get? transfer-records {transfer-id: transfer-id}) (err ERR-INVALID-TRANSFER))))
    (if (var-get paused) (err ERR-PAUSED)
      (if (is-eq (get status record) "pending")
        (if (is-eq tx-sender (get target-institution record))
          (let ((equivalency (map-get? course-equivalencies {source-course: (get course-id record), target-institution: (get target-institution record)}))
                (adjusted-credits (if (is-some equivalency)
                                    (/ (* (get credits record) (get credit-multiplier (unwrap-panic equivalency))) u100)
                                    (get credits record)))
                (current-credits (default-to {credits: u0, last-updated: u0} (map-get? student-credits {student: (get student record), institution: (get target-institution record)}))))
            (if (match (get expiry record) exp (<= block-height exp) true)
              (begin
                (map-set transfer-records {transfer-id: transfer-id} (merge record {status: "approved"}))
                (map-set transfer-approvals {transfer-id: transfer-id} {approved-by: tx-sender, approval-timestamp: block-height})
                (map-set student-credits {student: (get student record), institution: (get target-institution record)}
                  {credits: (+ (get credits current-credits) adjusted-credits), last-updated: block-height})
                (ok true)
              )
              (err ERR-EXPIRED-TRANSFER)
            )
          )
          (err ERR-UNAUTHORIZED)
        )
        (err ERR-INVALID-STATUS)
      )
    )
  )
)

(define-public (reject-transfer (transfer-id uint))
  (let ((record (unwrap! (map-get? transfer-records {transfer-id: transfer-id}) (err ERR-INVALID-TRANSFER))))
    (if (var-get paused) (err ERR-PAUSED)
      (if (is-eq (get status record) "pending")
        (if (is-eq tx-sender (get target-institution record))
          (begin
            (map-set transfer-records {transfer-id: transfer-id} (merge record {status: "rejected"}))
            (ok true)
          )
          (err ERR-UNAUTHORIZED)
        )
        (err ERR-INVALID-STATUS)
      )
    )
  )
)

(define-public (revoke-transfer (transfer-id uint))
  (let ((record (unwrap! (map-get? transfer-records {transfer-id: transfer-id}) (err ERR-INVALID-TRANSFER))))
    (if (var-get paused) (err ERR-PAUSED)
      (if (is-eq (get status record) "approved")
        (if (or (is-eq tx-sender (get source-institution record)) (is-eq tx-sender (get target-institution record)))
          (let ((current-credits (unwrap! (map-get? student-credits {student: (get student record), institution: (get target-institution record)}) (err ERR-INVALID-STUDENT)))
                (equivalency (map-get? course-equivalencies {source-course: (get course-id record), target-institution: (get target-institution record)}))
                (adjusted-credits (if (is-some equivalency)
                                    (/ (* (get credits record) (get credit-multiplier (unwrap-panic equivalency))) u100)
                                    (get credits record))))
            (if (>= (get credits current-credits) adjusted-credits)
              (begin
                (map-set transfer-records {transfer-id: transfer-id} (merge record {status: "revoked"}))
                (map-set student-credits {student: (get student record), institution: (get target-institution record)}
                  {credits: (- (get credits current-credits) adjusted-credits), last-updated: block-height})
                (ok true)
              )
              (err ERR-INSUFFICIENT-CREDITS)
            )
          )
          (err ERR-UNAUTHORIZED)
        )
        (err ERR-ALREADY-REVOKED)
      )
    )
  )
)

(define-public (set-course-equivalency (source-course (buff 32)) (target-institution principal) (equivalent-course (buff 32)) (credit-multiplier uint))
  (if (is-owner tx-sender)
    (ok (map-set course-equivalencies {source-course: source-course, target-institution: target-institution} {equivalent-course: equivalent-course, credit-multiplier: credit-multiplier}))
    (err ERR-UNAUTHORIZED)
  )
)

;; Read-Only Functions
(define-read-only (get-student-credits (student principal) (institution principal))
  (map-get? student-credits {student: student, institution: institution})
)

(define-read-only (get-transfer-record (transfer-id uint))
  (map-get? transfer-records {transfer-id: transfer-id})
)

(define-read-only (get-student-history (student principal))
  (map-get? student-transfer-history {student: student})
)

(define-read-only (get-course-equivalency (source-course (buff 32)) (target-institution principal))
  (map-get? course-equivalencies {source-course: source-course, target-institution: target-institution})
)

(define-read-only (is-institution-approved (institution principal))
  (match (map-get? approved-institutions {institution: institution})
    entry (get verified entry)
    false
  )
)

(define-read-only (get-contract-paused)
  (var-get paused)
)

(define-read-only (get-total-transfers)
  (var-get total-transfers)
)

(define-read-only (get-transfer-fee)
  (var-get transfer-fee)
)

(define-read-only (get-contract-owner)
  (var-get contract-owner)
)

(define-read-only (verify-transfer (transfer-id uint))
  (let ((record (map-get? transfer-records {transfer-id: transfer-id})))
    (if (is-some record)
      (let ((unwrapped (unwrap-panic record)))
        (if (is-eq (get status unwrapped) "approved")
          (ok true)
          (err ERR-NOT-APPROVED)
        )
      )
      (err ERR-INVALID-TRANSFER)
    )
  )
)