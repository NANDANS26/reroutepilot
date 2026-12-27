import type { NormalizedCustomerInput, PersistedCustomerRecord } from "./ndr.types";

export interface CustomerRepositoryPort {
  upsertCustomer(brandId: string, input: NormalizedCustomerInput): Promise<PersistedCustomerRecord>;
}

export class NdrCustomerService {
  constructor(private readonly repo: CustomerRepositoryPort) {}

  async resolveOrCreateCustomer(
    brandId: string,
    input: NormalizedCustomerInput
  ): Promise<PersistedCustomerRecord> {
    return this.repo.upsertCustomer(brandId, input);
  }
}
