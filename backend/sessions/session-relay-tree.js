// The relay tree of a session ("mesh"): a member may pass a broadcast on to other members,
// forming a tree under the presenter. It never becomes a cycle, and when a relay leaves,
// its children move to the presenter.
function createRelayTree({ current, get }) {
    // Attaches a member as the child of a relay parent.
    function addChild(parentId, childId) {
        if (!current()) return false;
        const parent = get(parentId);
        const child = get(childId);
        if (!parent || !child || parentId === childId) return false;
        if (child.parentId) return false; // already attached
        // The child must not already be an ancestor of the parent, otherwise the
        // relay graph becomes cyclic and the tree walk would recurse forever.
        let ancestor = parent;
        const seen = new Set();
        while (ancestor && !seen.has(ancestor.id)) {
            if (ancestor.id === childId) return false;
            seen.add(ancestor.id);
            ancestor = ancestor.parentId ? get(ancestor.parentId) : null;
        }
        parent.children.add(childId);
        child.parentId = parentId;
        child.role = 'relay';
        return true;
    }

    function removeChild(parentId, childId) {
        if (!current()) return false;
        const parent = get(parentId);
        const child = get(childId);
        if (!parent || !child) return false;
        parent.children.delete(childId);
        if (child.parentId === parentId) child.parentId = null;
        if (child.role === 'relay' && !child.parentId) child.role = 'viewer';
        return true;
    }

    function tree() {
        if (!current()) return null;
        const rootId = current().broadcasterId;
        if (!rootId) return null;
        const build = (id, visited = new Set()) => {
            const student = get(id);
            if (!student || visited.has(id)) return null;
            visited.add(id);
            return {
                id: student.id,
                role: student.role,
                isSharing: student.isSharing,
                children: Array.from(student.children)
                    .map((childId) => build(childId, visited))
                    .filter(Boolean)
            };
        };
        return build(rootId);
    }

    // A leaving member's children move to the presenter (or become direct members).
    function detachAll(student) {
        if (student.children && student.children.size > 0) {
            const newParent = current().broadcasterId && current().broadcasterId !== student.id
                ? current().broadcasterId : null;
            for (const childId of Array.from(student.children)) {
                const child = get(childId);
                if (child) {
                    child.parentId = newParent;
                    if (!newParent && child.role === 'relay') child.role = 'viewer';
                    if (newParent) {
                        const parent = get(newParent);
                        if (parent) parent.children.add(childId);
                        else child.parentId = null;
                    }
                }
            }
            student.children.clear();
        }
    }

    function countRelays() {
        if (!current()) return 0;
        return Array.from(current().students.values()).filter(
            (s) => s.role === 'relay'
        ).length;
    }

    return { addChild, removeChild, tree, detachAll, countRelays };
}

module.exports = { createRelayTree };
