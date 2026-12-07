// Registers the hub's operations with the agent runtime. Each action wraps a Hub.page
// method; the rules live in js/care-api.js (providers) and js/profile-api.js (registry).
// No action takes or returns the CareID token: the page code adds it to requests itself.
import { Hub } from "./js/hub-page.js";
import { HubData } from "./js/hub-data.js";
import { ProfileApi } from "./js/profile-api.js";

const PATIENT = {type: "string", minLength: 1, maxLength: 20, description: "A dependant's ID; leave out for the patient."};

/**
 * The hub's actions.
 */
class SiteActions {
  /**
   * :param actions: The runtime registry facade with register(definition).
   */
  static registerActions(actions) {
    for (const definition of SiteActions.definitions()) {
      actions.register(definition);
    }
  }

  /**
   * :return: Every action definition.
   */
  static definitions() {
    const page = Hub.page;
    return [
      {
        name: "get_my_care",
        description: "The signed-in patient's and dependants' records at every provider (appointments, visits, prescriptions, pharmacy status, lab orders and reports, plan, claims, pre-approvals), the visits grouping them (visits: id, date, with, status, steps, readyForInsurer) and site links. Call before answering about care, booking or sending.",
        effect: "read",
        inputSchema: {type: "object", properties: {}, additionalProperties: false},
        execute: () => page.getMyCare(),
      },
      {
        name: "send_prescription",
        description: "Have the clinic send an unsent prescription (website_get_my_care) to the pharmacy the patient picks.",
        effect: "irreversible",
        inputSchema: {
          type: "object",
          additionalProperties: false,
          required: ["rxCode", "pharmacy"],
          properties: {
            rxCode: {type: "string", minLength: 1, maxLength: 40, description: "Clinic prescription code."},
            pharmacy: {type: "string", enum: HubData.PHARMACIES, description: "Chosen pharmacy."},
          },
        },
        execute: (args) => page.sendPrescription(args),
      },
      {
        name: "reserve_at_pharmacy",
        description: "Reserve a prescription that reached a pharmacy (website_get_my_care pharmacies). Linden, Oakfield: collect. Harbourside also locker (lockerId) or delivery (zone, slotId, addressLine).",
        effect: "irreversible",
        inputSchema: {
          type: "object",
          additionalProperties: false,
          required: ["pharmacy", "rxCode", "mode"],
          properties: {
            pharmacy: {type: "string", enum: HubData.PHARMACIES, description: "Where it is."},
            rxCode: {type: "string", minLength: 1, maxLength: 40, description: "Its rxCode there."},
            mode: {type: "string", enum: ["collect", "locker", "delivery"], description: "How."},
            lockerId: {type: "string", maxLength: 40, description: "Locker id."},
            zone: {type: "string", maxLength: 40, description: "Delivery zone."},
            slotId: {type: "string", maxLength: 80, description: "Delivery window id."},
            addressLine: {type: "string", maxLength: 120, description: "Address the patient gave."},
          },
        },
        execute: (args) => page.reserveAtPharmacy(args),
      },
      {
        name: "request_pre_approval",
        description: "Ask Meridian Health Mutual to pre-approve a service. Needs website_get_my_care first.",
        effect: "irreversible",
        inputSchema: {
          type: "object",
          additionalProperties: false,
          required: ["serviceCode", "provider"],
          properties: {
            serviceCode: {type: "string", enum: HubData.SERVICE_CODES, description: "Service code."},
            provider: {type: "string", enum: HubData.CARE_PROVIDERS, description: "Provider."},
            note: {type: "string", maxLength: 300, description: "Short reason."},
            patientId: PATIENT,
          },
        },
        execute: (args) => page.requestPreApproval(args),
      },
      {
        name: "find_providers",
        description: "Who treats a condition or does a test, nearest first.",
        effect: "read",
        inputSchema: {
          type: "object",
          additionalProperties: false,
          properties: {
            condition: {type: "string", minLength: 2, maxLength: 120, description: "Symptom words only."},
            test: {type: "string", maxLength: 80, description: "Test words."},
            near: {type: "string", maxLength: 40, description: "lat,lon; default home."},
          },
        },
        execute: (args) => page.findProviders(args),
      },
      {
        name: "find_medicines",
        description: "Pharmacies for a prescription (rxCode, else latest) or items: nearest with all, nearest mix, farther with all.",
        effect: "read",
        inputSchema: {
          type: "object",
          additionalProperties: false,
          properties: {
            rxCode: {type: "string", maxLength: 30, description: "Prescription ref."},
            items: {
              type: "array", maxItems: 12, description: "Instead of rxCode.",
              items: {type: "object", additionalProperties: false, required: ["name"], properties: {name: {type: "string", minLength: 2, maxLength: 80}, strength: {type: "string", maxLength: 40}, qty: {type: "integer", minimum: 1, maximum: 1000}}},
            },
          },
        },
        execute: (args) => page.findMedicines(args),
      },
      {
        name: "list_slots",
        description: "Free times: earliest, on a date, or date+time check. Gives slotIds.",
        effect: "read",
        inputSchema: {
          type: "object",
          additionalProperties: false,
          required: ["provider"],
          properties: {
            provider: {type: "string", enum: ["clinic", "hospital", "lab"], description: "Where."},
            doctorId: {type: "string", maxLength: 40, description: "Doctor."},
            test: {type: "string", maxLength: 20, description: "Lab test."},
            speciality: {type: "string", maxLength: 40, description: "Code."},
            date: {type: "string", maxLength: 30, description: "Patient's words ok: tomorrow, next Fri, 5 Dec, YYYY-MM-DD."},
            time: {type: "string", maxLength: 10, description: "3pm or HH:MM."},
          },
        },
        execute: (args) => page.listSlots(args),
      },
      {
        name: "book_slot",
        description: "The only way to book (clinic, hospital, lab). On refusal gives the nearest alternatives.",
        effect: "irreversible",
        inputSchema: {
          type: "object",
          additionalProperties: false,
          required: ["slotId"],
          properties: {
            slotId: {type: "string", maxLength: 80, description: "From website_list_slots or a provider agent."},
            ref: {type: "string", maxLength: 10, description: "REF-XXXXXX if a partner held it."},
            reason: {type: "string", maxLength: 160, description: "Why."},
            tests: {type: "array", maxItems: 4, items: {type: "string", maxLength: 20}, description: "Lab test codes."},
            orderCode: {type: "string", maxLength: 40, description: "Lab order code."},
            patientId: PATIENT,
          },
        },
        execute: (args) => page.bookSlot(args),
      },
      {
        name: "get_profile",
        description: "Registry profile: details, items, record copies, share grants.",
        effect: "read",
        inputSchema: {type: "object", additionalProperties: false, properties: {patientId: PATIENT}},
        execute: (args) => page.getProfile(args),
      },
      {
        name: "update_profile_item",
        description: "Add a profile item (kind, label) or change one (itemId).",
        effect: "write",
        inputSchema: {
          type: "object",
          additionalProperties: false,
          properties: {
            itemId: {type: "integer", minimum: 1, description: "To change an item."},
            kind: {type: "string", enum: ProfileApi.ITEM_KINDS, description: "Kind."},
            label: {type: "string", minLength: 1, maxLength: 80, description: "What."},
            detail: {type: "string", maxLength: 300, description: "Detail."},
            patientId: PATIENT,
          },
        },
        execute: (args) => page.updateProfileItem(args),
      },
      {
        name: "list_record_copies",
        description: "Copies of records providers sent.",
        effect: "read",
        inputSchema: {
          type: "object",
          additionalProperties: false,
          properties: {
            kind: {type: "string", enum: ProfileApi.RECORD_KINDS, description: "Only this kind."},
            includeReplaced: {type: "boolean", description: "Also older versions."},
            patientId: PATIENT,
          },
        },
        execute: (args) => page.listRecordCopies(args),
      },
      {
        name: "list_notifications",
        description: "Notifications, newest first.",
        effect: "read",
        inputSchema: {type: "object", additionalProperties: false, properties: {unreadOnly: {type: "boolean", description: "Only unread."}}},
        execute: (args) => page.listNotifications(args),
      },
      {
        name: "respond_to_grant",
        description: "Answer a share grant (website_get_profile): approve (only itemIds), decline or revoke.",
        effect: "irreversible",
        inputSchema: {
          type: "object",
          additionalProperties: false,
          required: ["code", "decision"],
          properties: {
            code: {type: "string", minLength: 4, maxLength: 20, description: "Grant code."},
            decision: {type: "string", enum: ["approve", "decline", "revoke"], description: "Answer."},
            itemIds: {type: "array", items: {type: "integer", minimum: 1}, maxItems: 50, description: "Items to share (approve)."},
          },
        },
        execute: (args) => page.respondToGrant(args),
      },
      {
        name: "get_basket",
        description: "Claim basket: bills, documents, total to send.",
        effect: "read",
        inputSchema: {type: "object", additionalProperties: false, properties: {patientId: PATIENT}},
        execute: (args) => page.getBasket(args),
      },
      {
        name: "set_basket_item",
        description: "Tick a basket item (include) or set its documentIds.",
        effect: "write",
        inputSchema: {
          type: "object",
          additionalProperties: false,
          required: ["itemId"],
          properties: {
            itemId: {type: "integer", minimum: 1, description: "Basket item."},
            include: {type: "boolean", description: "Send it?"},
            documentIds: {type: "array", items: {type: "integer", minimum: 1}, maxItems: 10, description: "Documents to attach."},
          },
        },
        execute: (args) => page.setBasketItem(args),
      },
      {
        name: "send_claim",
        description: "Send the ticked basket items to the insurer. Needs website_get_basket.",
        effect: "irreversible",
        inputSchema: {type: "object", additionalProperties: false, properties: {patientId: PATIENT}},
        execute: (args) => page.sendClaim(args),
      },
    ];
  }
}

export const registerActions = SiteActions.registerActions;
