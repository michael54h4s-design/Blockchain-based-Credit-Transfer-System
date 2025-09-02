// CreditLedger.test.ts
import { describe, expect, it, beforeEach } from "vitest";

// Interfaces for type safety
interface ClarityResponse<T> {
  ok: boolean;
  value: T | number; // number for error codes
}

interface StudentCredits {
  credits: number;
  lastUpdated: number;
}

interface TransferRecord {
  student: string;
  sourceInstitution: string;
  targetInstitution: string;
  courseId: Uint8Array; // Represent buff 32 as Uint8Array
  credits: number;
  status: string;
  timestamp: number;
  approver: string;
  metadata: string;
  expiry: number | null;
}

interface CourseEquivalency {
  equivalentCourse: Uint8Array;
  creditMultiplier: number;
}

interface ApprovedInstitution {
  verified: boolean;
  verificationTimestamp: number;
}

interface TransferApproval {
  approvedBy: string;
  approvalTimestamp: number;
}

interface StudentHistory {
  transfers: number[];
}

interface ContractState {
  contractOwner: string;
  paused: boolean;
  totalTransfers: number;
  transferFee: number;
  studentCredits: Map<string, StudentCredits>; // Key: `${student}-${institution}`
  transferRecords: Map<number, TransferRecord>;
  studentTransferHistory: Map<string, StudentHistory>;
  courseEquivalencies: Map<string, CourseEquivalency>; // Key: `${sourceCourseHex}-${targetInstitution}`
  approvedInstitutions: Map<string, ApprovedInstitution>;
  transferApprovals: Map<number, TransferApproval>;
}

// Mock contract implementation
class CreditLedgerMock {
  private state: ContractState = {
    contractOwner: "deployer",
    paused: false,
    totalTransfers: 0,
    transferFee: 1000000,
    studentCredits: new Map(),
    transferRecords: new Map(),
    studentTransferHistory: new Map(),
    courseEquivalencies: new Map(),
    approvedInstitutions: new Map(),
    transferApprovals: new Map(),
  };

  private MAX_METADATA_LEN = 500;
  private MAX_HISTORY_LEN = 50;
  private ERR_UNAUTHORIZED = 100;
  private ERR_INVALID_INSTITUTION = 102;
  private ERR_INVALID_AMOUNT = 109;
  private ERR_METADATA_TOO_LONG = 113;
  private ERR_PAUSED = 108;
  private ERR_INVALID_TRANSFER = 104;
  private ERR_INVALID_STATUS = 112;
  private ERR_EXPIRED_TRANSFER = 107;
  private ERR_NOT_APPROVED = 110;
  private ERR_ALREADY_REVOKED = 111;
  private ERR_INSUFFICIENT_CREDITS = 106;

  private mockBlockHeight = 1000;
  private mockTxSender = "deployer";

  // Helper to set mock tx-sender and block-height for tests
  setMockContext(txSender: string, blockHeight: number) {
    this.mockTxSender = txSender;
    this.mockBlockHeight = blockHeight;
  }

  private isOwner(caller: string): boolean {
    return caller === this.state.contractOwner;
  }

  private isApprovedInstitution(institution: string): boolean {
    return this.state.approvedInstitutions.get(institution)?.verified ?? false;
  }

  private appendToHistory(student: string, transferId: number): ClarityResponse<boolean> {
    const currentHistory = this.state.studentTransferHistory.get(student) ?? { transfers: [] };
    if (currentHistory.transfers.length >= this.MAX_HISTORY_LEN) {
      return { ok: false, value: this.ERR_INVALID_TRANSFER };
    }
    currentHistory.transfers.push(transferId);
    this.state.studentTransferHistory.set(student, currentHistory);
    return { ok: true, value: true };
  }

  private getStudentCreditsKey(student: string, institution: string): string {
    return `${student}-${institution}`;
  }

  private getEquivalencyKey(sourceCourse: Uint8Array, targetInstitution: string): string {
    return `${Array.from(sourceCourse).map(b => b.toString(16).padStart(2, '0')).join('')}-${targetInstitution}`;
  }

  setOwner(newOwner: string): ClarityResponse<boolean> {
    if (!this.isOwner(this.mockTxSender)) {
      return { ok: false, value: this.ERR_UNAUTHORIZED };
    }
    this.state.contractOwner = newOwner;
    return { ok: true, value: true };
  }

  pauseContract(): ClarityResponse<boolean> {
    if (!this.isOwner(this.mockTxSender)) {
      return { ok: false, value: this.ERR_UNAUTHORIZED };
    }
    this.state.paused = true;
    return { ok: true, value: true };
  }

  unpauseContract(): ClarityResponse<boolean> {
    if (!this.isOwner(this.mockTxSender)) {
      return { ok: false, value: this.ERR_UNAUTHORIZED };
    }
    this.state.paused = false;
    return { ok: true, value: true };
  }

  setTransferFee(newFee: number): ClarityResponse<boolean> {
    if (!this.isOwner(this.mockTxSender)) {
      return { ok: false, value: this.ERR_UNAUTHORIZED };
    }
    this.state.transferFee = newFee;
    return { ok: true, value: true };
  }

  addApprovedInstitution(institution: string): ClarityResponse<boolean> {
    if (!this.isOwner(this.mockTxSender)) {
      return { ok: false, value: this.ERR_UNAUTHORIZED };
    }
    this.state.approvedInstitutions.set(institution, { verified: true, verificationTimestamp: this.mockBlockHeight });
    return { ok: true, value: true };
  }

  removeApprovedInstitution(institution: string): ClarityResponse<boolean> {
    if (!this.isOwner(this.mockTxSender)) {
      return { ok: false, value: this.ERR_UNAUTHORIZED };
    }
    this.state.approvedInstitutions.set(institution, { verified: false, verificationTimestamp: this.mockBlockHeight });
    return { ok: true, value: true };
  }

  recordTransfer(
    student: string,
    sourceInstitution: string,
    targetInstitution: string,
    courseId: Uint8Array,
    credits: number,
    metadata: string,
    expiry: number | null
  ): ClarityResponse<number> {
    if (this.state.paused) {
      return { ok: false, value: this.ERR_PAUSED };
    }
    if (!this.isApprovedInstitution(sourceInstitution) || !this.isApprovedInstitution(targetInstitution)) {
      return { ok: false, value: this.ERR_INVALID_INSTITUTION };
    }
    if (credits <= 0) {
      return { ok: false, value: this.ERR_INVALID_AMOUNT };
    }
    if (metadata.length > this.MAX_METADATA_LEN) {
      return { ok: false, value: this.ERR_METADATA_TOO_LONG };
    }
    const transferId = this.state.totalTransfers + 1;
    this.state.transferRecords.set(transferId, {
      student,
      sourceInstitution,
      targetInstitution,
      courseId,
      credits,
      status: "pending",
      timestamp: this.mockBlockHeight,
      approver: this.mockTxSender,
      metadata,
      expiry,
    });
    const appendResult = this.appendToHistory(student, transferId);
    if (!appendResult.ok) {
      return appendResult;
    }
    this.state.totalTransfers = transferId;
    return { ok: true, value: transferId };
  }

  approveTransfer(transferId: number): ClarityResponse<boolean> {
    if (this.state.paused) {
      return { ok: false, value: this.ERR_PAUSED };
    }
    const record = this.state.transferRecords.get(transferId);
    if (!record) {
      return { ok: false, value: this.ERR_INVALID_TRANSFER };
    }
    if (record.status !== "pending") {
      return { ok: false, value: this.ERR_INVALID_STATUS };
    }
    if (this.mockTxSender !== record.targetInstitution) {
      return { ok: false, value: this.ERR_UNAUTHORIZED };
    }
    if (record.expiry !== null && this.mockBlockHeight > record.expiry) {
      return { ok: false, value: this.ERR_EXPIRED_TRANSFER };
    }
    const equivalencyKey = this.getEquivalencyKey(record.courseId, record.targetInstitution);
    const equivalency = this.state.courseEquivalencies.get(equivalencyKey);
    const adjustedCredits = equivalency
      ? Math.floor((record.credits * equivalency.creditMultiplier) / 100)
      : record.credits;
    const creditsKey = this.getStudentCreditsKey(record.student, record.targetInstitution);
    const currentCredits = this.state.studentCredits.get(creditsKey) ?? { credits: 0, lastUpdated: 0 };
    this.state.studentCredits.set(creditsKey, { credits: currentCredits.credits + adjustedCredits, lastUpdated: this.mockBlockHeight });
    record.status = "approved";
    this.state.transferRecords.set(transferId, record);
    this.state.transferApprovals.set(transferId, { approvedBy: this.mockTxSender, approvalTimestamp: this.mockBlockHeight });
    return { ok: true, value: true };
  }

  rejectTransfer(transferId: number): ClarityResponse<boolean> {
    if (this.state.paused) {
      return { ok: false, value: this.ERR_PAUSED };
    }
    const record = this.state.transferRecords.get(transferId);
    if (!record) {
      return { ok: false, value: this.ERR_INVALID_TRANSFER };
    }
    if (record.status !== "pending") {
      return { ok: false, value: this.ERR_INVALID_STATUS };
    }
    if (this.mockTxSender !== record.targetInstitution) {
      return { ok: false, value: this.ERR_UNAUTHORIZED };
    }
    record.status = "rejected";
    this.state.transferRecords.set(transferId, record);
    return { ok: true, value: true };
  }

  revokeTransfer(transferId: number): ClarityResponse<boolean> {
    if (this.state.paused) {
      return { ok: false, value: this.ERR_PAUSED };
    }
    const record = this.state.transferRecords.get(transferId);
    if (!record) {
      return { ok: false, value: this.ERR_INVALID_TRANSFER };
    }
    if (record.status !== "approved") {
      return { ok: false, value: this.ERR_ALREADY_REVOKED };
    }
    if (this.mockTxSender !== record.sourceInstitution && this.mockTxSender !== record.targetInstitution) {
      return { ok: false, value: this.ERR_UNAUTHORIZED };
    }
    const equivalencyKey = this.getEquivalencyKey(record.courseId, record.targetInstitution);
    const equivalency = this.state.courseEquivalencies.get(equivalencyKey);
    const adjustedCredits = equivalency
      ? Math.floor((record.credits * equivalency.creditMultiplier) / 100)
      : record.credits;
    const creditsKey = this.getStudentCreditsKey(record.student, record.targetInstitution);
    const currentCredits = this.state.studentCredits.get(creditsKey);
    if (!currentCredits || currentCredits.credits < adjustedCredits) {
      return { ok: false, value: this.ERR_INSUFFICIENT_CREDITS };
    }
    this.state.studentCredits.set(creditsKey, { credits: currentCredits.credits - adjustedCredits, lastUpdated: this.mockBlockHeight });
    record.status = "revoked";
    this.state.transferRecords.set(transferId, record);
    return { ok: true, value: true };
  }

  setCourseEquivalency(
    sourceCourse: Uint8Array,
    targetInstitution: string,
    equivalentCourse: Uint8Array,
    creditMultiplier: number
  ): ClarityResponse<boolean> {
    if (!this.isOwner(this.mockTxSender)) {
      return { ok: false, value: this.ERR_UNAUTHORIZED };
    }
    const key = this.getEquivalencyKey(sourceCourse, targetInstitution);
    this.state.courseEquivalencies.set(key, { equivalentCourse, creditMultiplier });
    return { ok: true, value: true };
  }

  getStudentCredits(student: string, institution: string): ClarityResponse<StudentCredits | null> {
    const key = this.getStudentCreditsKey(student, institution);
    return { ok: true, value: this.state.studentCredits.get(key) ?? null };
  }

  getTransferRecord(transferId: number): ClarityResponse<TransferRecord | null> {
    return { ok: true, value: this.state.transferRecords.get(transferId) ?? null };
  }

  getStudentHistory(student: string): ClarityResponse<StudentHistory | null> {
    return { ok: true, value: this.state.studentTransferHistory.get(student) ?? null };
  }

  getCourseEquivalency(sourceCourse: Uint8Array, targetInstitution: string): ClarityResponse<CourseEquivalency | null> {
    const key = this.getEquivalencyKey(sourceCourse, targetInstitution);
    return { ok: true, value: this.state.courseEquivalencies.get(key) ?? null };
  }

  isInstitutionApproved(institution: string): ClarityResponse<boolean> {
    return { ok: true, value: this.isApprovedInstitution(institution) };
  }

  getContractPaused(): ClarityResponse<boolean> {
    return { ok: true, value: this.state.paused };
  }

  getTotalTransfers(): ClarityResponse<number> {
    return { ok: true, value: this.state.totalTransfers };
  }

  getTransferFee(): ClarityResponse<number> {
    return { ok: true, value: this.state.transferFee };
  }

  getContractOwner(): ClarityResponse<string> {
    return { ok: true, value: this.state.contractOwner };
  }

  verifyTransfer(transferId: number): ClarityResponse<boolean> {
    const record = this.state.transferRecords.get(transferId);
    if (!record) {
      return { ok: false, value: this.ERR_INVALID_TRANSFER };
    }
    if (record.status === "approved") {
      return { ok: true, value: true };
    }
    return { ok: false, value: this.ERR_NOT_APPROVED };
  }
}

// Test setup
const accounts = {
  deployer: "deployer",
  institution1: "institution1",
  institution2: "institution2",
  student1: "student1",
  unauthorized: "unauthorized",
};

const mockCourseId = new Uint8Array(32).fill(1); // Sample buff 32
const mockEquivalentCourse = new Uint8Array(32).fill(2);

describe("CreditLedger Contract", () => {
  let contract: CreditLedgerMock;

  beforeEach(() => {
    contract = new CreditLedgerMock();
    contract.setMockContext(accounts.deployer, 1000);
  });

  it("should allow owner to add approved institution", () => {
    const result = contract.addApprovedInstitution(accounts.institution1);
    expect(result).toEqual({ ok: true, value: true });
    expect(contract.isInstitutionApproved(accounts.institution1)).toEqual({ ok: true, value: true });
  });

  it("should prevent non-owner from adding institution", () => {
    contract.setMockContext(accounts.unauthorized, 1000);
    const result = contract.addApprovedInstitution(accounts.institution1);
    expect(result).toEqual({ ok: false, value: 100 });
  });

  it("should record a transfer successfully", () => {
    contract.addApprovedInstitution(accounts.institution1);
    contract.addApprovedInstitution(accounts.institution2);
    contract.setMockContext(accounts.institution1, 1000);

    const result = contract.recordTransfer(
      accounts.student1,
      accounts.institution1,
      accounts.institution2,
      mockCourseId,
      30,
      "Transfer for CS101",
      null
    );
    expect(result).toEqual({ ok: true, value: 1 });

    const record = contract.getTransferRecord(1);
    expect(record.value?.status).toBe("pending");
    expect(record.value?.credits).toBe(30);
  });

  it("should prevent transfer if paused", () => {
    contract.pauseContract();
    const result = contract.recordTransfer(
      accounts.student1,
      accounts.institution1,
      accounts.institution2,
      mockCourseId,
      30,
      "Transfer for CS101",
      null
    );
    expect(result).toEqual({ ok: false, value: 108 });
  });

  it("should approve transfer and update credits", () => {
    contract.addApprovedInstitution(accounts.institution1);
    contract.addApprovedInstitution(accounts.institution2);
    contract.setCourseEquivalency(mockCourseId, accounts.institution2, mockEquivalentCourse, 100);
    contract.setMockContext(accounts.institution1, 1000);
    contract.recordTransfer(
      accounts.student1,
      accounts.institution1,
      accounts.institution2,
      mockCourseId,
      30,
      "Transfer for CS101",
      null
    );

    contract.setMockContext(accounts.institution2, 1001);
    const approveResult = contract.approveTransfer(1);
    expect(approveResult).toEqual({ ok: true, value: true });

    const credits = contract.getStudentCredits(accounts.student1, accounts.institution2);
    expect(credits.value?.credits).toBe(30);
  });

  it("should reject transfer", () => {
    contract.addApprovedInstitution(accounts.institution1);
    contract.addApprovedInstitution(accounts.institution2);
    contract.setMockContext(accounts.institution1, 1000);
    contract.recordTransfer(
      accounts.student1,
      accounts.institution1,
      accounts.institution2,
      mockCourseId,
      30,
      "Transfer for CS101",
      null
    );

    contract.setMockContext(accounts.institution2, 1001);
    const rejectResult = contract.rejectTransfer(1);
    expect(rejectResult).toEqual({ ok: true, value: true });

    const record = contract.getTransferRecord(1);
    expect(record.value?.status).toBe("rejected");
  });

  it("should revoke approved transfer and deduct credits", () => {
    contract.addApprovedInstitution(accounts.institution1);
    contract.addApprovedInstitution(accounts.institution2);
    contract.setCourseEquivalency(mockCourseId, accounts.institution2, mockEquivalentCourse, 100);
    contract.setMockContext(accounts.institution1, 1000);
    contract.recordTransfer(
      accounts.student1,
      accounts.institution1,
      accounts.institution2,
      mockCourseId,
      30,
      "Transfer for CS101",
      null
    );

    contract.setMockContext(accounts.institution2, 1001);
    contract.approveTransfer(1);

    contract.setMockContext(accounts.institution1, 1002);
    const revokeResult = contract.revokeTransfer(1);
    expect(revokeResult).toEqual({ ok: true, value: true });

    const credits = contract.getStudentCredits(accounts.student1, accounts.institution2);
    expect(credits.value?.credits).toBe(0);
    const record = contract.getTransferRecord(1);
    expect(record.value?.status).toBe("revoked");
  });

  it("should prevent revocation if insufficient credits", () => {
    contract.addApprovedInstitution(accounts.institution1);
    contract.addApprovedInstitution(accounts.institution2);
    contract.setCourseEquivalency(mockCourseId, accounts.institution2, mockEquivalentCourse, 100);
    contract.setMockContext(accounts.institution1, 1000);
    contract.recordTransfer(
      accounts.student1,
      accounts.institution1,
      accounts.institution2,
      mockCourseId,
      30,
      "Transfer for CS101",
      null
    );

    contract.setMockContext(accounts.institution2, 1001);
    contract.approveTransfer(1);

    // Manually adjust credits to be less
    const creditsKey = `${accounts.student1}-${accounts.institution2}`;
    contract.state.studentCredits.set(creditsKey, { credits: 20, lastUpdated: 1001 });

    contract.setMockContext(accounts.institution1, 1002);
    const revokeResult = contract.revokeTransfer(1);
    expect(revokeResult).toEqual({ ok: false, value: 106 });
  });

  it("should verify approved transfer", () => {
    contract.addApprovedInstitution(accounts.institution1);
    contract.addApprovedInstitution(accounts.institution2);
    contract.setMockContext(accounts.institution1, 1000);
    contract.recordTransfer(
      accounts.student1,
      accounts.institution1,
      accounts.institution2,
      mockCourseId,
      30,
      "Transfer for CS101",
      null
    );

    contract.setMockContext(accounts.institution2, 1001);
    contract.approveTransfer(1);

    const verifyResult = contract.verifyTransfer(1);
    expect(verifyResult).toEqual({ ok: true, value: true });
  });

  it("should fail verification for non-approved transfer", () => {
    contract.addApprovedInstitution(accounts.institution1);
    contract.addApprovedInstitution(accounts.institution2);
    contract.setMockContext(accounts.institution1, 1000);
    contract.recordTransfer(
      accounts.student1,
      accounts.institution1,
      accounts.institution2,
      mockCourseId,
      30,
      "Transfer for CS101",
      null
    );

    const verifyResult = contract.verifyTransfer(1);
    expect(verifyResult).toEqual({ ok: false, value: 110 });
  });

  it("should handle expiry in transfer approval", () => {
    contract.addApprovedInstitution(accounts.institution1);
    contract.addApprovedInstitution(accounts.institution2);
    contract.setMockContext(accounts.institution1, 1000);
    contract.recordTransfer(
      accounts.student1,
      accounts.institution1,
      accounts.institution2,
      mockCourseId,
      30,
      "Transfer for CS101",
      1005
    );

    contract.setMockContext(accounts.institution2, 1006); // After expiry
    const approveResult = contract.approveTransfer(1);
    expect(approveResult).toEqual({ ok: false, value: 107 });
  });

  it("should enforce metadata length limit", () => {
    contract.addApprovedInstitution(accounts.institution1);
    contract.addApprovedInstitution(accounts.institution2);
    contract.setMockContext(accounts.institution1, 1000);
    const longMetadata = "a".repeat(501);
    const result = contract.recordTransfer(
      accounts.student1,
      accounts.institution1,
      accounts.institution2,
      mockCourseId,
      30,
      longMetadata,
      null
    );
    expect(result).toEqual({ ok: false, value: 113 });
  });
});