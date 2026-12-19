import XCTest
@testable import ClowderComputerCore

final class RolesTests: XCTestCase {
    func testEveryRowOfTheMap() {
        let map: [(String, String)] = [
            ("AXButton", "Button"), ("AXTextField", "Edit"), ("AXTextArea", "Edit"),
            ("AXCheckBox", "CheckBox"), ("AXRadioButton", "RadioButton"),
            ("AXPopUpButton", "ComboBox"), ("AXComboBox", "ComboBox"),
            ("AXMenuItem", "MenuItem"), ("AXLink", "Hyperlink"), ("AXRow", "ListItem"),
            ("AXCell", "DataItem"), ("AXStaticText", "Text"), ("AXWebArea", "Document"),
            ("AXSlider", "Slider"), ("AXMenuButton", "SplitButton"),
        ]
        for (role, type) in map {
            XCTAssertEqual(controlType(role: role, parentRole: nil), type, role)
        }
    }

    func testRadioInTabGroupIsTabItem() {
        XCTAssertEqual(controlType(role: "AXRadioButton", parentRole: "AXTabGroup"), "TabItem")
        XCTAssertEqual(controlType(role: "AXRadioButton", parentRole: "AXGroup"), "RadioButton")
    }

    func testOtherRolesAreNotKept() {
        XCTAssertNil(controlType(role: "AXGroup", parentRole: nil))
        XCTAssertNil(controlType(role: "AXWindow", parentRole: "AXTabGroup"))
    }
}
