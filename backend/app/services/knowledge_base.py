POLICIES = [
    {"topic": "personal loan documents", "text": "Typical demo checklist: identity proof, address proof, income proof, and recent bank statements. Actual requirements depend on the lender's current policy."},
    {"topic": "loan status", "text": "A submitted application is pending review. Only an authorized human reviewer can approve or reject an application."},
    {"topic": "credit limit", "text": "A credit limit is the maximum permitted borrowing amount on a credit account. Available credit is the limit minus the outstanding balance."},
    {"topic": "data privacy", "text": "Use synthetic data in this training application. Do not enter real customer credentials, account numbers, identity documents, or other sensitive personal information."},
]

def retrieve_policy(question: str) -> list[dict]:
    q = question.lower()
    terms = set(q.replace("?", "").replace(",", "").split())
    scored = []
    for item in POLICIES:
        topic_terms = set(item["topic"].split())
        score = len(terms & topic_terms)
        if score:
            scored.append((score, item))
    scored.sort(key=lambda x: x[0], reverse=True)
    return [item for _, item in scored[:2]]
