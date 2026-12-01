"""Check for exact view reuse between two prepared doorway captures."""


def reject_duplicate_views(captures):
    """Receipts must already have validated, chronological, source-bound frame hashes."""
    forward, reverse = (tuple(frame['sha256'] for frame in capture['frames']) for capture in captures)
    if forward == reverse or forward == reverse[::-1]:
        raise ValueError('Both videos contain the same prepared views. Record two separate walks through the doorway.')
