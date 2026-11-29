// packages/sdk/examples/source-control-provider/service/review-drafts.ts
var DRAFT_REVIEW_BODY = "​";
var REVIEW_SCAN_PAGES = 10;
var REVIEW_SCAN_SIZE = 50;
var text = (input, key) => {
  const value = input[key];
  return String(value) === value ? value : "";
};
var integer = (input, key) => {
  const value = input[key];
  return Number.isInteger(value) ? Number(value) : 0;
};
var objectOf = (input, key) => {
  const value = input[key];
  return Object(value) === value && !Array.isArray(value) && value !== null ? Object(value) : {};
};
var positiveInt = (value) => value != null && Number.isInteger(value) && value > 0 ? value : null;
var repoPath = (target) => `/repos/${encodeURIComponent(target.owner)}/${encodeURIComponent(target.name)}`;
var personOf = (user) => {
  if (!user?.login)
    return null;
  return user.avatar_url ? { login: user.login, avatarUrl: user.avatar_url } : { login: user.login };
};
var mapDraftComment = (comment) => {
  const newPos = positiveInt(comment.new_position);
  const oldPos = positiveInt(comment.old_position);
  const position = positiveInt(comment.line) ?? newPos ?? oldPos;
  const side = oldPos !== null && newPos === null ? "old" : "new";
  return {
    id: String(comment.id),
    path: comment.path ?? "",
    side,
    line: position,
    startLine: null,
    body: comment.body ?? "",
    author: personOf(comment.user)
  };
};
var createReviewDrafts = (api, Refused, readPull) => {
  const pendingOf = async (call, target, login) => {
    for (let page = 1;page <= REVIEW_SCAN_PAGES; page += 1) {
      const { data, total } = await api(call, "GET", `${repoPath(target)}/pulls/${target.number}/reviews`, {
        query: { page: String(page), limit: String(REVIEW_SCAN_SIZE) }
      });
      const found = data.find((review) => review.state === "PENDING" && (!login || !review.user?.login || review.user.login === login));
      if (found)
        return found;
      if (data.length === 0 && (total === null || page * REVIEW_SCAN_SIZE >= total))
        return null;
      if (page === 1 && data.length === total)
        return null;
    }
    throw new Refused(`The pull request has more reviews than this Git host scans (${REVIEW_SCAN_PAGES * REVIEW_SCAN_SIZE})`, 502, "SCAN_LIMIT");
  };
  const commentsOf = async (call, target, reviewId) => (await api(call, "GET", `${repoPath(target)}/pulls/${target.number}/reviews/${encodeURIComponent(String(reviewId))}/comments`)).data;
  const viewerOf = (call) => {
    const login = call.session.user?.login;
    if (!login)
      throw new Refused("A review needs a signed-in account", 401);
    return login;
  };
  const requiredPending = async (call, target, login) => {
    const found = await pendingOf(call, target, login);
    if (!found)
      throw new Refused("There is no pending review on this pull request", 404);
    return found;
  };
  const reviewState = async (call, input) => {
    const target = {
      owner: text(objectOf(input, "project"), "owner") || text(input, "owner"),
      name: text(objectOf(input, "project"), "name") || text(input, "repo"),
      number: integer(input, "number")
    };
    const login = call.session.user?.login ?? "";
    const [pull, pending] = await Promise.all([readPull(call, target, target.number ?? 0), pendingOf(call, target, login)]);
    const draft = pending ? {
      id: String(pending.id),
      body: pending.body ?? "",
      comments: (await commentsOf(call, target, pending.id)).map(mapDraftComment)
    } : null;
    return {
      connected: true,
      viewerIsAuthor: login.length > 0 && pull.user?.login === login,
      headSha: pull.head.sha.toLowerCase(),
      draft,
      threads: [],
      truncated: false
    };
  };
  const perform = async (call, kind, normalized, target) => {
    const repo = `${repoPath(target)}/pulls/${target.number}/reviews`;
    switch (kind) {
      case "change-request-review-comment": {
        viewerOf(call);
        if (!target.headSha)
          throw new Refused("The review needs the pull request head", 400, "INVALID_SOURCE_CONTROL_MUTATION_CONTEXT");
        const position = objectOf(normalized, "position");
        const line = integer(position, "line");
        if (integer(position, "startLine")) {
          throw new Refused("This forge comments on one line only; select a single line to comment on", 422);
        }
        const comment = { path: text(position, "path"), body: text(normalized, "body") };
        if (line) {
          const old = text(position, "side") === "old";
          comment.new_position = old ? 0 : line;
          comment.old_position = old ? line : 0;
        }
        await api(call, "POST", repo, {
          body: { event: "PENDING", body: DRAFT_REVIEW_BODY, commit_id: target.headSha, comments: [comment] }
        });
        return {};
      }
      case "change-request-review-comment-delete":
        viewerOf(call);
        throw new Refused("This forge cannot remove one review comment; discard the review instead", 422);
      case "change-request-review-comment-update": {
        const login = viewerOf(call);
        const pending = await requiredPending(call, target, login);
        const commentId = text(normalized, "commentId");
        const comments = await commentsOf(call, target, pending.id);
        if (!comments.some((comment) => String(comment.id) === commentId)) {
          throw new Refused("The comment is not in the pending review", 409, "SOURCE_CONTROL_MUTATION_TARGET_INVALID");
        }
        await api(call, "PATCH", `${repoPath(target)}/issues/comments/${encodeURIComponent(commentId)}`, { body: { body: text(normalized, "body") } });
        return {};
      }
      case "change-request-review-discard": {
        const login = viewerOf(call);
        const pending = await pendingOf(call, target, login);
        if (!pending)
          return {};
        await api(call, "DELETE", `${repo}/${encodeURIComponent(String(pending.id))}`);
        return {};
      }
      default:
        throw new Refused(`${kind} is not a review write this Git host offers`, 501, "UNSUPPORTED");
    }
  };
  const reconcile = async (call, kind, target) => {
    if (kind === "change-request-review-discard") {
      const login = call.session.user?.login ?? "";
      const pending = await pendingOf(call, target, login).catch(() => {
        return;
      });
      return pending === null ? { state: "succeeded", result: {} } : { state: "outcome-unknown" };
    }
    return { state: "outcome-unknown" };
  };
  return { reviewState, perform, reconcile };
};
export {
  createReviewDrafts
};
