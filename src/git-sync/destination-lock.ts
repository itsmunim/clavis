export interface DestinationLockTarget {
  provider: string;
  apiBaseUrl: string | null;
  repositoryOwnerOrGroup: string;
  repositoryName: string;
  branch: string;
}

export function destinationLockKey(destination: DestinationLockTarget): string {
  const target = [
    destination.provider,
    destination.apiBaseUrl ?? '',
    `${destination.repositoryOwnerOrGroup}/${destination.repositoryName}`.toLowerCase(),
    destination.branch,
  ].join(':');
  return `clavis:git-destination:${target}`;
}
